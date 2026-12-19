//! Read-only Upscale prop-firm integration (IDEA-11).
//!
//! Security invariants:
//! * The API key lives only on the Rust side: Windows Credential Manager (DPAPI
//!   file fallback), macOS Keychain (0600 file fallback) or a 0600 file on other
//!   Unix systems. The fallback files live in `<data>/secrets`, outside `backups/`.
//! * The key is never returned to the WebView: commands only expose a masked form.
//! * Requests are GET-only, HTTPS-only, go to `https://api.upscale.trade` with no
//!   redirects, a timeout and a response size cap. The `Authorization` header is
//!   passed to curl through stdin (`--config -`), never through argv.

use super::{rename_with_retry, unique_temp_path, AppState, OkResult, StorePaths};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use tauri::State;

const UPSCALE_API_BASE: &str = "https://api.upscale.trade";
const UPSCALE_MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
const UPSCALE_TIMEOUT_SECS: &str = "20";
#[cfg(any(target_os = "macos", test))]
const UPSCALE_KEYCHAIN_SERVICE: &str = "com.famasalo.tradejournal.upscale";
const FP9_SCALE: i128 = 1_000_000_000;
const ERR_UNAUTHORIZED: &str =
    "Upscale отклонил API-ключ (401). Проверьте ключ или создайте новый.";

type SecretCache = HashMap<(PathBuf, String), String>;

static UPSCALE_SECRET_LOCK: Mutex<()> = Mutex::new(());
static UPSCALE_SECRET_CACHE: Mutex<Option<SecretCache>> = Mutex::new(None);

/// Returns true for every field the Upscale API documents as an fp9 raw integer string.
fn is_fp9_field(key: &str) -> bool {
    matches!(
        key,
        "size"
            | "notional"
            | "margin"
            | "pnl"
            | "funding"
            | "fee"
            | "feeRate"
            | "exchangedQuote"
            | "exchangedBase"
            | "pnlInEvent"
            | "rawPnlInEvent"
            | "feeInEvent"
            | "fundingInEvent"
            | "roe"
            | "scalpingCoefficient"
            | "triggerPrice"
            | "requestedTriggerPrice"
            | "stopPrice"
            | "limitPrice"
            | "stopTriggerPrice"
            | "takeTriggerPrice"
            | "trailingStopActivationPrice"
            | "trailingStopOffset"
            | "indexPrice"
            | "amount"
            | "baseSize"
            | "realizedPnl"
            | "accountBalance"
            | "initialAccountBalance"
            | "currentEquity"
            | "maxEquity"
            | "dayStartEquity"
    )
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpscaleStatus {
    connected: bool,
    masked_key: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpscaleRequest {
    kind: String,
    id: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
}

/* ------------------------------------------------------------------ */
/* Validation helpers                                                  */
/* ------------------------------------------------------------------ */

fn valid_tj_account_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Keys look like `usk_<token>`. The charset is restricted so the key can be
/// embedded in a quoted curl config line and a `security -i` command without
/// any escaping or injection risk.
fn valid_upscale_key(key: &str) -> bool {
    key.starts_with("usk_")
        && key.len() >= 12
        && key.len() <= 512
        && key.bytes().all(|b| {
            b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b'~' | b'+' | b'/' | b'=')
        })
}

fn mask_upscale_key(key: &str) -> String {
    let tail: String = key
        .chars()
        .rev()
        .take(4)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    if key.chars().count() < 12 {
        return "usk_••••".to_string();
    }
    format!("usk_••••{tail}")
}

fn scrub_secret(text: &str, secret: &str) -> String {
    if secret.is_empty() {
        return text.to_string();
    }
    text.replace(secret, "***")
}

/* ------------------------------------------------------------------ */
/* fp9 parsing                                                         */
/* ------------------------------------------------------------------ */

/// Converts an fp9 raw integer string (value scaled by 10^9) into an exact
/// decimal string without going through floating point.
fn parse_fp9(raw: &str) -> Option<String> {
    let digits = raw.strip_prefix('-').unwrap_or(raw);
    let negative = digits.len() != raw.len();
    if digits.is_empty() || digits.len() > 36 || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if digits.len() > 1 && digits.starts_with('0') {
        return None;
    }
    if negative && digits == "0" {
        return None;
    }
    let value: i128 = digits.parse().ok()?;
    let whole = value / FP9_SCALE;
    let frac = value % FP9_SCALE;
    let sign = if negative && value != 0 { "-" } else { "" };
    if frac == 0 {
        return Some(format!("{sign}{whole}"));
    }
    let mut frac_buf = [0u8; 9];
    let mut rem = frac;
    for slot in frac_buf.iter_mut().rev() {
        *slot = b'0' + (rem % 10) as u8;
        rem /= 10;
    }
    let mut end = frac_buf.len();
    while end > 0 && frac_buf[end - 1] == b'0' {
        end -= 1;
    }
    let trimmed = std::str::from_utf8(&frac_buf[..end]).ok()?;
    Some(format!("{sign}{whole}.{trimmed}"))
}

/// Rewrites every documented fp9 field in-place into an exact decimal string.
fn convert_fp9_fields(value: &mut serde_json::Value) {
    match value {
        serde_json::Value::Object(map) => {
            for (key, child) in map.iter_mut() {
                if is_fp9_field(key) {
                    if let serde_json::Value::String(raw) = child {
                        if let Some(decimal) = parse_fp9(raw) {
                            *raw = decimal;
                            continue;
                        }
                    }
                }
                convert_fp9_fields(child);
            }
        }
        serde_json::Value::Array(items) => {
            for item in items.iter_mut() {
                convert_fp9_fields(item);
            }
        }
        _ => {}
    }
}

/* ------------------------------------------------------------------ */
/* Endpoint allowlist                                                  */
/* ------------------------------------------------------------------ */

fn valid_upscale_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn require_upscale_id(id: &str) -> Result<&str, String> {
    if valid_upscale_id(id) {
        Ok(id)
    } else {
        Err("Некорректный идентификатор Upscale.".to_string())
    }
}

fn endpoint_path(request: &UpscaleRequest) -> Result<String, String> {
    let id = request.id.as_deref().unwrap_or("").trim();
    match request.kind.as_str() {
        "accounts" => Ok("/accounts/with-risk-status".to_string()),
        "markets" => {
            if id.is_empty() {
                Ok("/v2/markets".to_string())
            } else {
                Ok(format!("/v2/markets?accountId={}", require_upscale_id(id)?))
            }
        }
        "active" => Ok(format!("/positions/{}/active", require_upscale_id(id)?)),
        "history" => {
            let limit = request.limit.unwrap_or(50).clamp(1, 100);
            let offset = request.offset.unwrap_or(0).min(100_000);
            Ok(format!(
                "/positions/{}/portfolio/history?limit={limit}&offset={offset}",
                require_upscale_id(id)?
            ))
        }
        "position" => Ok(format!("/positions/{}", require_upscale_id(id)?)),
        "positionEvents" => Ok(format!("/positions/{}/history", require_upscale_id(id)?)),
        _ => Err("Неизвестный запрос Upscale.".to_string()),
    }
}

fn valid_endpoint_path(path: &str) -> bool {
    path.starts_with('/')
        && !path.contains("..")
        && !path.contains("//")
        && path.len() <= 200
        && path.bytes().all(|b| {
            b.is_ascii_alphanumeric() || matches!(b, b'/' | b'-' | b'_' | b'?' | b'=' | b'&')
        })
}

/* ------------------------------------------------------------------ */
/* HTTP via the system curl                                            */
/* ------------------------------------------------------------------ */

fn curl_binary() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
        PathBuf::from(root).join("System32").join("curl.exe")
    }
    #[cfg(target_os = "macos")]
    {
        PathBuf::from("/usr/bin/curl")
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        PathBuf::from("curl")
    }
}

fn read_limited<R: Read>(reader: R, max_bytes: usize) -> std::io::Result<(Vec<u8>, bool)> {
    let mut buf = Vec::new();
    reader.take((max_bytes + 1) as u64).read_to_end(&mut buf)?;
    let overflow = buf.len() > max_bytes;
    if overflow {
        buf.truncate(max_bytes);
    }
    Ok((buf, overflow))
}

/// Splits curl stdout produced with `-w "\n%{http_code}"` into body and status.
fn split_curl_output(stdout: &str) -> Result<(u16, &str), String> {
    let (body, code) = stdout
        .rsplit_once('\n')
        .ok_or_else(|| "Некорректный ответ Upscale.".to_string())?;
    let code: u16 = code
        .trim()
        .parse()
        .map_err(|_| "Некорректный ответ Upscale.".to_string())?;
    Ok((code, body))
}

fn map_upscale_response(code: u16, body: &str) -> Result<serde_json::Value, String> {
    match code {
        200..=299 => {
            let mut value: serde_json::Value = serde_json::from_str(body)
                .map_err(|_| "Upscale вернул некорректный JSON.".to_string())?;
            convert_fp9_fields(&mut value);
            Ok(value)
        }
        401 => Err(ERR_UNAUTHORIZED.to_string()),
        403 => {
            if body.contains("api_trading_not_enabled") {
                Err("На счёте Upscale выключена опция api_trading. Включите её в терминале Upscale.".to_string())
            } else {
                Err("Нет доступа к счёту Upscale (403).".to_string())
            }
        }
        404 => Err("Счёт или позиция Upscale не найдены (404).".to_string()),
        429 => Err("Превышен лимит запросов Upscale. Синхронизация повторится позже.".to_string()),
        _ => Err(format!("Upscale вернул ошибку HTTP {code}.")),
    }
}

fn build_curl_args(url: &str) -> [&str; 21] {
    [
        "-q",
        "--proto",
        "=https",
        "--proto-redir",
        "=https",
        "--tlsv1.2",
        "--max-redirs",
        "0",
        "--silent",
        "--show-error",
        "--max-time",
        UPSCALE_TIMEOUT_SECS,
        "--request",
        "GET",
        "--header",
        "Accept: application/json",
        "--write-out",
        "\\n%{http_code}",
        "--config",
        "-",
        url,
    ]
}

fn build_curl_config(api_key: &str) -> Result<String, String> {
    if !valid_upscale_key(api_key) {
        return Err("Некорректный формат API-ключа Upscale.".to_string());
    }
    Ok(format!("header = \"Authorization: Bearer {api_key}\"\n"))
}

fn format_curl_connect_error(stderr_text: &str, api_key: &str) -> String {
    let detail = scrub_secret(stderr_text.trim(), api_key);
    if detail.is_empty() {
        "Не удалось подключиться к Upscale.".to_string()
    } else {
        format!("Не удалось подключиться к Upscale: {detail}")
    }
}

fn upscale_get(api_key: &str, path: &str) -> Result<serde_json::Value, String> {
    let config = build_curl_config(api_key)?;
    if !valid_endpoint_path(path) {
        return Err("Неизвестный запрос Upscale.".to_string());
    }
    let url = format!("{UPSCALE_API_BASE}{path}");

    let mut command = Command::new(curl_binary());
    command
        .args(build_curl_args(&url))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = command
        .spawn()
        .map_err(|error| format!("Не удалось запустить запрос к Upscale: {error}"))?;

    // The secret header travels only through stdin, never through argv.
    let write_result = match child.stdin.take() {
        Some(mut stdin) => stdin.write_all(config.as_bytes()),
        None => Err(std::io::Error::other("stdin unavailable")),
    };
    if write_result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
        return Err("Не удалось передать параметры запроса к Upscale.".to_string());
    }

    let stdout_result = match child.stdout.take() {
        Some(stdout) => read_limited(stdout, UPSCALE_MAX_RESPONSE_BYTES + 16),
        None => Err(std::io::Error::other("stdout unavailable")),
    };
    if !matches!(stdout_result, Ok((_, false))) {
        let _ = child.kill();
    }
    let stderr_text = child
        .stderr
        .take()
        .and_then(|pipe| read_limited(pipe, 4096).ok())
        .map(|(buf, _)| String::from_utf8_lossy(&buf).trim().to_string())
        .unwrap_or_default();
    let status = child
        .wait()
        .map_err(|error| format!("Не удалось завершить запрос к Upscale: {error}"))?;

    let (stdout, overflow) =
        stdout_result.map_err(|error| format!("Не удалось прочитать ответ Upscale: {error}"))?;
    if overflow {
        return Err("Ответ Upscale слишком большой.".to_string());
    }
    if !status.success() {
        return Err(format_curl_connect_error(&stderr_text, api_key));
    }
    let text =
        String::from_utf8(stdout).map_err(|_| "Ответ Upscale не является UTF-8.".to_string())?;
    let (code, body) = split_curl_output(&text)?;
    map_upscale_response(code, body)
}

/* ------------------------------------------------------------------ */
/* Secret storage                                                      */
/* ------------------------------------------------------------------ */

fn secrets_dir(paths: &StorePaths) -> PathBuf {
    paths.data_dir.join("secrets")
}

fn secret_fallback_path(paths: &StorePaths, tj_account_id: &str) -> PathBuf {
    #[cfg(target_os = "windows")]
    let ext = "dpapi";
    #[cfg(not(target_os = "windows"))]
    let ext = "key";
    secrets_dir(paths).join(format!("upscale-{tj_account_id}.{ext}"))
}

fn write_temp_then_rename(
    options: &fs::OpenOptions,
    temp: &Path,
    path: &Path,
    content: &[u8],
) -> std::io::Result<()> {
    let mut file = options.open(temp)?;
    file.write_all(content)?;
    file.sync_all()?;
    drop(file);
    rename_with_retry(temp, path)
}

fn write_private_file(path: &Path, content: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(parent, fs::Permissions::from_mode(0o700))?;
        }
    }
    let temp = unique_temp_path(path);
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let result = write_temp_then_rename(&options, &temp, path, content);
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

fn read_private_file(path: &Path) -> std::io::Result<Option<Vec<u8>>> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_file() => {}
        Ok(_) => return Err(std::io::Error::other("secret file is not a regular file")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    }
    let file = fs::File::open(path)?;
    let (buf, overflow) = read_limited(file, 16 * 1024)?;
    if overflow {
        return Err(std::io::Error::other("secret file is too large"));
    }
    Ok(Some(buf))
}

fn store_fallback_secret(paths: &StorePaths, tj_account_id: &str, key: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    let payload = win_secret::dpapi_protect(key.as_bytes())?;
    #[cfg(not(target_os = "windows"))]
    let payload = key.as_bytes().to_vec();
    write_private_file(&secret_fallback_path(paths, tj_account_id), &payload)
        .map_err(|error| format!("Не удалось сохранить ключ Upscale: {error}"))
}

fn load_fallback_secret(paths: &StorePaths, tj_account_id: &str) -> Result<Option<String>, String> {
    let Some(payload) = read_private_file(&secret_fallback_path(paths, tj_account_id))
        .map_err(|error| format!("Не удалось прочитать ключ Upscale: {error}"))?
    else {
        return Ok(None);
    };
    #[cfg(target_os = "windows")]
    let plain = win_secret::dpapi_unprotect(&payload)?;
    #[cfg(not(target_os = "windows"))]
    let plain = payload;
    let key = String::from_utf8(plain).map_err(|_| "Ключ Upscale повреждён.".to_string())?;
    let key = key.trim().to_string();
    Ok(if valid_upscale_key(&key) {
        Some(key)
    } else {
        None
    })
}

fn delete_fallback_secret(paths: &StorePaths, tj_account_id: &str) -> Result<(), String> {
    match fs::remove_file(secret_fallback_path(paths, tj_account_id)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("Не удалось удалить ключ Upscale: {error}")),
    }
}

fn store_secret(paths: &StorePaths, tj_account_id: &str, key: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        if win_secret::cred_write(&credential_target(tj_account_id), key).is_ok() {
            let _ = delete_fallback_secret(paths, tj_account_id);
            return Ok(());
        }
    }
    #[cfg(target_os = "macos")]
    {
        if mac_keychain::write(tj_account_id, key).is_ok() {
            let _ = delete_fallback_secret(paths, tj_account_id);
            return Ok(());
        }
    }
    store_fallback_secret(paths, tj_account_id, key)?;
    #[cfg(target_os = "windows")]
    win_secret::cred_delete(&credential_target(tj_account_id));
    #[cfg(target_os = "macos")]
    mac_keychain::delete(tj_account_id);
    Ok(())
}

fn load_secret(paths: &StorePaths, tj_account_id: &str) -> Result<Option<String>, String> {
    #[cfg(target_os = "windows")]
    {
        if let Ok(Some(key)) = win_secret::cred_read(&credential_target(tj_account_id)) {
            if valid_upscale_key(&key) {
                return Ok(Some(key));
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(Some(key)) = mac_keychain::read(tj_account_id) {
            if valid_upscale_key(&key) {
                return Ok(Some(key));
            }
        }
    }
    load_fallback_secret(paths, tj_account_id)
}

fn delete_secret(paths: &StorePaths, tj_account_id: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    win_secret::cred_delete(&credential_target(tj_account_id));
    #[cfg(target_os = "macos")]
    mac_keychain::delete(tj_account_id);
    delete_fallback_secret(paths, tj_account_id)
}

#[cfg(any(target_os = "windows", test))]
fn credential_target(tj_account_id: &str) -> String {
    format!("TradeJournal:upscale:{tj_account_id}")
}

#[cfg(target_os = "windows")]
mod win_secret {
    use std::ffi::c_void;

    const CRED_TYPE_GENERIC: u32 = 1;
    const CRED_PERSIST_LOCAL_MACHINE: u32 = 2;
    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x1;

    #[repr(C)]
    #[allow(dead_code)]
    struct FileTime {
        low_date_time: u32,
        high_date_time: u32,
    }

    #[repr(C)]
    #[allow(dead_code)]
    struct CredentialW {
        flags: u32,
        cred_type: u32,
        target_name: *mut u16,
        comment: *mut u16,
        last_written: FileTime,
        credential_blob_size: u32,
        credential_blob: *mut u8,
        persist: u32,
        attribute_count: u32,
        attributes: *mut c_void,
        target_alias: *mut u16,
        user_name: *mut u16,
    }

    #[repr(C)]
    struct DataBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }

    #[allow(non_snake_case)]
    #[link(name = "advapi32")]
    extern "system" {
        fn CredWriteW(credential: *const CredentialW, flags: u32) -> i32;
        fn CredReadW(
            target_name: *const u16,
            cred_type: u32,
            flags: u32,
            credential: *mut *mut CredentialW,
        ) -> i32;
        fn CredDeleteW(target_name: *const u16, cred_type: u32, flags: u32) -> i32;
        fn CredFree(buffer: *const c_void);
    }

    #[allow(non_snake_case)]
    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(
            data_in: *const DataBlob,
            description: *const u16,
            optional_entropy: *const DataBlob,
            reserved: *const c_void,
            prompt: *const c_void,
            flags: u32,
            data_out: *mut DataBlob,
        ) -> i32;
        fn CryptUnprotectData(
            data_in: *const DataBlob,
            description: *mut *mut u16,
            optional_entropy: *const DataBlob,
            reserved: *const c_void,
            prompt: *const c_void,
            flags: u32,
            data_out: *mut DataBlob,
        ) -> i32;
    }

    #[allow(non_snake_case)]
    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(mem: *mut c_void) -> *mut c_void;
    }

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub(super) fn cred_write(target: &str, secret: &str) -> Result<(), String> {
        let mut target_w = wide(target);
        let mut user_w = wide("TradeJournal");
        let mut blob = secret.as_bytes().to_vec();
        let blob_size =
            u32::try_from(blob.len()).map_err(|_| "Ключ слишком длинный.".to_string())?;
        let credential = CredentialW {
            flags: 0,
            cred_type: CRED_TYPE_GENERIC,
            target_name: target_w.as_mut_ptr(),
            comment: std::ptr::null_mut(),
            last_written: FileTime {
                low_date_time: 0,
                high_date_time: 0,
            },
            credential_blob_size: blob_size,
            credential_blob: blob.as_mut_ptr(),
            persist: CRED_PERSIST_LOCAL_MACHINE,
            attribute_count: 0,
            attributes: std::ptr::null_mut(),
            target_alias: std::ptr::null_mut(),
            user_name: user_w.as_mut_ptr(),
        };
        // SAFETY: every pointer in `credential` points into a live, NUL-terminated
        // buffer owned by this stack frame for the duration of the call.
        let ok = unsafe { CredWriteW(&credential, 0) };
        blob.fill(0);
        if ok != 0 {
            Ok(())
        } else {
            Err(format!(
                "Credential Manager: {}",
                std::io::Error::last_os_error()
            ))
        }
    }

    pub(super) fn cred_read(target: &str) -> Result<Option<String>, String> {
        let target_w = wide(target);
        let mut credential: *mut CredentialW = std::ptr::null_mut();
        // SAFETY: `target_w` is NUL-terminated; on success Windows allocates the
        // credential, which is released with `CredFree` below.
        let ok = unsafe { CredReadW(target_w.as_ptr(), CRED_TYPE_GENERIC, 0, &mut credential) };
        if ok == 0 || credential.is_null() {
            return Ok(None);
        }
        // SAFETY: `credential` is a valid CREDENTIALW returned by CredReadW; the blob
        // pointer/size pair describes memory owned by that allocation.
        let bytes = unsafe {
            let cred = &*credential;
            let size = cred.credential_blob_size as usize;
            let bytes = if cred.credential_blob.is_null() || size == 0 {
                Vec::new()
            } else {
                std::slice::from_raw_parts(cred.credential_blob, size).to_vec()
            };
            CredFree(credential as *const c_void);
            bytes
        };
        Ok(String::from_utf8(bytes).ok())
    }

    pub(super) fn cred_delete(target: &str) {
        let target_w = wide(target);
        // SAFETY: `target_w` is a NUL-terminated UTF-16 buffer alive for the call.
        let _ = unsafe { CredDeleteW(target_w.as_ptr(), CRED_TYPE_GENERIC, 0) };
    }

    pub(super) fn dpapi_protect(plain: &[u8]) -> Result<Vec<u8>, String> {
        let input = DataBlob {
            cb_data: u32::try_from(plain.len()).map_err(|_| "Ключ слишком длинный.".to_string())?,
            pb_data: plain.as_ptr() as *mut u8,
        };
        let mut output = DataBlob {
            cb_data: 0,
            pb_data: std::ptr::null_mut(),
        };
        // SAFETY: `input` borrows `plain` for the duration of the call; DPAPI only
        // reads it. On success `output` holds a LocalAlloc buffer freed below.
        let ok = unsafe {
            CryptProtectData(
                &input,
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 || output.pb_data.is_null() {
            return Err(format!("DPAPI: {}", std::io::Error::last_os_error()));
        }
        // SAFETY: `output` was filled by CryptProtectData and is freed exactly once.
        let bytes = unsafe {
            let bytes =
                std::slice::from_raw_parts(output.pb_data, output.cb_data as usize).to_vec();
            LocalFree(output.pb_data as *mut c_void);
            bytes
        };
        Ok(bytes)
    }

    pub(super) fn dpapi_unprotect(cipher: &[u8]) -> Result<Vec<u8>, String> {
        let input = DataBlob {
            cb_data: u32::try_from(cipher.len()).map_err(|_| "Ключ повреждён.".to_string())?,
            pb_data: cipher.as_ptr() as *mut u8,
        };
        let mut output = DataBlob {
            cb_data: 0,
            pb_data: std::ptr::null_mut(),
        };
        // SAFETY: same contract as `dpapi_protect`.
        let ok = unsafe {
            CryptUnprotectData(
                &input,
                std::ptr::null_mut(),
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 || output.pb_data.is_null() {
            return Err("Не удалось расшифровать ключ Upscale.".to_string());
        }
        // SAFETY: `output` was filled by CryptUnprotectData and is freed exactly once.
        let bytes = unsafe {
            let bytes =
                std::slice::from_raw_parts(output.pb_data, output.cb_data as usize).to_vec();
            LocalFree(output.pb_data as *mut c_void);
            bytes
        };
        Ok(bytes)
    }
}

#[cfg(target_os = "macos")]
mod mac_keychain {
    use super::{read_limited, UPSCALE_KEYCHAIN_SERVICE};
    use std::io::Write;
    use std::process::{Command, Stdio};

    const SECURITY: &str = "/usr/bin/security";

    pub(super) fn write(account: &str, secret: &str) -> Result<(), String> {
        // `security -i` reads commands from stdin, so the key never shows up in
        // the process list. Account ids and keys are restricted to a charset that
        // needs no quoting escapes.
        let mut child = Command::new(SECURITY)
            .arg("-i")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| error.to_string())?;
        let script = format!(
            "add-generic-password -U -a \"{account}\" -s \"{UPSCALE_KEYCHAIN_SERVICE}\" -w \"{secret}\"\n"
        );
        let write_result = match child.stdin.take() {
            Some(mut stdin) => stdin.write_all(script.as_bytes()),
            None => Err(std::io::Error::other("stdin unavailable")),
        };
        let status = child.wait().map_err(|error| error.to_string())?;
        write_result.map_err(|error| error.to_string())?;
        if !status.success() {
            return Err("Keychain write failed".to_string());
        }
        match read(account) {
            Ok(Some(stored)) if stored == secret => Ok(()),
            _ => Err("Keychain verification failed".to_string()),
        }
    }

    pub(super) fn read(account: &str) -> Result<Option<String>, String> {
        let mut child = Command::new(SECURITY)
            .args([
                "find-generic-password",
                "-a",
                account,
                "-s",
                UPSCALE_KEYCHAIN_SERVICE,
                "-w",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| error.to_string())?;
        let output = child
            .stdout
            .take()
            .map(|pipe| read_limited(pipe, 4096))
            .transpose()
            .map_err(|error| error.to_string());
        let status = child.wait().map_err(|error| error.to_string())?;
        let output = output?;
        if !status.success() {
            return Ok(None);
        }
        Ok(output.and_then(|(buf, overflow)| {
            if overflow {
                None
            } else {
                String::from_utf8(buf)
                    .ok()
                    .map(|text| text.trim().to_string())
            }
        }))
    }

    pub(super) fn delete(account: &str) {
        let _ = Command::new(SECURITY)
            .args([
                "delete-generic-password",
                "-a",
                account,
                "-s",
                UPSCALE_KEYCHAIN_SERVICE,
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

/* ------------------------------------------------------------------ */
/* Tauri commands                                                      */
/* ------------------------------------------------------------------ */

fn ensure_tj_account(id: &str) -> Result<String, String> {
    let trimmed = id.trim();
    if valid_tj_account_id(trimmed) {
        Ok(trimmed.to_string())
    } else {
        Err("Некорректный идентификатор счёта.".to_string())
    }
}

fn secret_cache_key(paths: &StorePaths, tj_account_id: &str) -> (PathBuf, String) {
    (paths.data_dir.clone(), tj_account_id.to_string())
}

// Callers must hold `UPSCALE_SECRET_LOCK` to keep lock ordering consistent.
fn cache_secret(paths: &StorePaths, tj_account_id: &str, key: &str) {
    let mut cache = super::lock_or_recover(&UPSCALE_SECRET_CACHE);
    cache
        .get_or_insert_with(HashMap::new)
        .insert(secret_cache_key(paths, tj_account_id), key.to_string());
}

fn invalidate_secret_cache(paths: &StorePaths, tj_account_id: &str, expected: Option<&str>) {
    let mut cache = super::lock_or_recover(&UPSCALE_SECRET_CACHE);
    if let Some(map) = cache.as_mut() {
        let key = secret_cache_key(paths, tj_account_id);
        let should_remove = match expected {
            Some(target) => map.get(&key).is_some_and(|cached| cached == target),
            None => true,
        };
        if should_remove {
            map.remove(&key);
        }
    }
}

fn load_secret_cached(paths: &StorePaths, tj_account_id: &str) -> Result<Option<String>, String> {
    {
        let cache = super::lock_or_recover(&UPSCALE_SECRET_CACHE);
        if let Some(key) = cache
            .as_ref()
            .and_then(|map| map.get(&secret_cache_key(paths, tj_account_id)))
        {
            return Ok(Some(key.clone()));
        }
    }
    let key = load_secret(paths, tj_account_id)?;
    if let Some(ref value) = key {
        cache_secret(paths, tj_account_id, value);
    }
    Ok(key)
}

fn status_for(paths: &StorePaths, tj_account_id: &str) -> Result<UpscaleStatus, String> {
    let key = load_secret_cached(paths, tj_account_id)?;
    Ok(UpscaleStatus {
        connected: key.is_some(),
        masked_key: key.as_deref().map(mask_upscale_key),
    })
}

#[tauri::command]
pub(crate) async fn upscale_status(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<UpscaleStatus, String> {
    let account = ensure_tj_account(&account_id)?;
    let paths = state.paths.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = super::lock_or_recover(&UPSCALE_SECRET_LOCK);
        status_for(&paths, &account)
    })
    .await
    .map_err(|error| format!("Сбой фоновой операции: {error}"))?
}

#[tauri::command]
pub(crate) async fn upscale_save_key(
    state: State<'_, AppState>,
    account_id: String,
    api_key: String,
) -> Result<UpscaleStatus, String> {
    let account = ensure_tj_account(&account_id)?;
    let key = api_key.trim().to_string();
    drop(api_key);
    if !valid_upscale_key(&key) {
        return Err(
            "Некорректный формат API-ключа Upscale: ключ должен начинаться с usk_.".to_string(),
        );
    }
    let paths = state.paths.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = super::lock_or_recover(&UPSCALE_SECRET_LOCK);
        if let Err(err) = store_secret(&paths, &account, &key) {
            invalidate_secret_cache(&paths, &account, None);
            return Err(err);
        }
        cache_secret(&paths, &account, &key);
        Ok(UpscaleStatus {
            connected: true,
            masked_key: Some(mask_upscale_key(&key)),
        })
    })
    .await
    .map_err(|error| format!("Сбой фоновой операции: {error}"))?
}

#[tauri::command]
pub(crate) async fn upscale_delete_key(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<OkResult, String> {
    let account = ensure_tj_account(&account_id)?;
    let paths = state.paths.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = super::lock_or_recover(&UPSCALE_SECRET_LOCK);
        invalidate_secret_cache(&paths, &account, None);
        delete_secret(&paths, &account)?;
        Ok(OkResult { ok: true })
    })
    .await
    .map_err(|error| format!("Сбой фоновой операции: {error}"))?
}

#[tauri::command]
pub(crate) async fn upscale_request(
    state: State<'_, AppState>,
    account_id: String,
    request: UpscaleRequest,
) -> Result<serde_json::Value, String> {
    let account = ensure_tj_account(&account_id)?;
    let path = endpoint_path(&request)?;
    let paths = state.paths.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let key = {
            let _guard = super::lock_or_recover(&UPSCALE_SECRET_LOCK);
            load_secret_cached(&paths, &account)?
        };
        let Some(key) = key else {
            return Err("Ключ Upscale не подключён для этого счёта.".to_string());
        };
        let result = upscale_get(&key, &path);
        if matches!(&result, Err(err) if err == ERR_UNAUTHORIZED) {
            let _guard = super::lock_or_recover(&UPSCALE_SECRET_LOCK);
            invalidate_secret_cache(&paths, &account, Some(&key));
        }
        result
    })
    .await
    .map_err(|error| format!("Сбой фоновой операции: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_paths(label: &str) -> (PathBuf, StorePaths) {
        let counter = super::super::TEMP_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "tradejournal-upscale-{label}-{}-{}",
            std::process::id(),
            counter
        ));
        fs::create_dir_all(&dir).unwrap();
        let paths = StorePaths {
            journal: dir.join("journal.json"),
            previous: dir.join("journal.previous.json"),
            backups: dir.join("backups"),
            screenshots: dir.join("screenshots"),
            data_dir: dir.clone(),
        };
        (dir, paths)
    }

    #[test]
    fn parse_fp9_converts_exactly_and_rejects_invalid_input() {
        assert_eq!(parse_fp9("100000000000").as_deref(), Some("100"));
        assert_eq!(parse_fp9("1500000000").as_deref(), Some("1.5"));
        assert_eq!(parse_fp9("-2500000").as_deref(), Some("-0.0025"));
        assert_eq!(parse_fp9("1").as_deref(), Some("0.000000001"));
        assert_eq!(parse_fp9("0").as_deref(), Some("0"));
        assert_eq!(
            parse_fp9("123456789012345678901234567").as_deref(),
            Some("123456789012345678.901234567")
        );
        for bad in [
            "",
            "-",
            "-0",
            "01",
            "1.5",
            "1e9",
            " 1",
            "abc",
            "+1",
            &"9".repeat(37),
        ] {
            assert!(parse_fp9(bad).is_none(), "{bad} must be rejected");
        }
    }

    #[test]
    fn convert_fp9_fields_only_touches_documented_numeric_fields() {
        let mut value = json!([{
            "idx": "123456789",
            "size": "2000000000",
            "notional": "130000000000000",
            "fee": "-1",
            "direction": "long",
            "order": { "stopTriggerPrice": "64000000000000", "id": "1000000000" }
        }]);
        convert_fp9_fields(&mut value);
        assert_eq!(value[0]["idx"], "123456789");
        assert_eq!(value[0]["size"], "2");
        assert_eq!(value[0]["notional"], "130000");
        assert_eq!(value[0]["fee"], "-0.000000001");
        assert_eq!(value[0]["order"]["stopTriggerPrice"], "64000");
        assert_eq!(value[0]["order"]["id"], "1000000000");
    }

    #[test]
    fn key_validation_and_masking_never_expose_the_secret() {
        let key = "usk_AbCdEf123456_xyz9";
        assert!(valid_upscale_key(key));
        assert_eq!(mask_upscale_key(key), "usk_••••xyz9");
        assert!(!mask_upscale_key(key).contains("AbCdEf"));
        for bad in [
            "",
            "abc_1234567890",
            "usk_short",
            "usk_has space123",
            "usk_quote\"123456",
            "usk_back\\slash1234",
            "usk_newline\n123456",
        ] {
            assert!(!valid_upscale_key(bad), "{bad:?} must be rejected");
        }
        assert_eq!(
            scrub_secret("error usk_abc123456789", "usk_abc123456789"),
            "error ***"
        );
    }

    #[test]
    fn endpoint_allowlist_rejects_traversal_and_unknown_kinds() {
        let uuid = "00000000-0000-4000-8000-000000000000";
        let req = |kind: &str, id: Option<&str>| UpscaleRequest {
            kind: kind.to_string(),
            id: id.map(str::to_string),
            limit: Some(500),
            offset: Some(10),
        };
        assert_eq!(
            endpoint_path(&req("accounts", None)).unwrap(),
            "/accounts/with-risk-status"
        );
        assert_eq!(
            endpoint_path(&req("history", Some(uuid))).unwrap(),
            format!("/positions/{uuid}/portfolio/history?limit=100&offset=10")
        );
        assert_eq!(
            endpoint_path(&req("positionEvents", Some(uuid))).unwrap(),
            format!("/positions/{uuid}/history")
        );
        assert!(endpoint_path(&req("active", Some("../../orders"))).is_err());
        assert!(endpoint_path(&req("active", Some("bad/id"))).is_err());
        assert!(endpoint_path(&req("active", Some("bad?x=1"))).is_err());
        assert!(endpoint_path(&req("createOrder", Some(uuid))).is_err());
        assert!(valid_endpoint_path("/positions/x/active"));
        assert!(!valid_endpoint_path("/positions/../orders"));
        assert!(!valid_endpoint_path("https://evil.example/"));
        assert!(!valid_endpoint_path("/a b"));
    }

    #[test]
    fn http_status_mapping_reports_clear_errors() {
        let (code, body) = split_curl_output("[{\"size\":\"1000000000\"}]\n200").unwrap();
        assert_eq!(code, 200);
        let value = map_upscale_response(code, body).unwrap();
        assert_eq!(value[0]["size"], "1");
        assert!(
            map_upscale_response(403, "{\"error\":\"api_trading_not_enabled\"}")
                .unwrap_err()
                .contains("api_trading")
        );
        assert!(map_upscale_response(401, "").unwrap_err().contains("401"));
        assert!(map_upscale_response(429, "").unwrap_err().contains("лимит"));
        assert!(map_upscale_response(200, "not json").is_err());
        assert!(split_curl_output("no status").is_err());
    }

    #[test]
    fn id_validators_accept_only_safe_identifiers() {
        assert!(valid_upscale_id("00000000-0000-4000-8000-000000000000"));
        assert!(valid_upscale_id("pos_12345"));
        assert!(!valid_upscale_id("../secret"));
        assert!(!valid_upscale_id("a/b"));
        assert!(!valid_upscale_id("a?b=1"));
        assert!(valid_tj_account_id("acc-main_1"));
        assert!(!valid_tj_account_id("../acc"));
        assert!(!valid_tj_account_id(""));
        assert_eq!(credential_target("acc1"), "TradeJournal:upscale:acc1");
        assert!(UPSCALE_KEYCHAIN_SERVICE.starts_with("com.famasalo"));
    }

    #[test]
    fn fallback_secret_file_roundtrip_lives_outside_backups_and_is_deleted() {
        let (dir, paths) = temp_paths("secret");
        let key = "usk_TestKey_1234567890";
        store_fallback_secret(&paths, "acc1", key).unwrap();
        let path = secret_fallback_path(&paths, "acc1");
        assert!(path.starts_with(dir.join("secrets")));
        assert!(!path.starts_with(&paths.backups));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        #[cfg(target_os = "windows")]
        {
            let raw = fs::read(&path).unwrap();
            assert!(
                !String::from_utf8_lossy(&raw).contains(key),
                "DPAPI file must not store plaintext"
            );
        }
        assert_eq!(
            load_fallback_secret(&paths, "acc1").unwrap().as_deref(),
            Some(key)
        );
        delete_fallback_secret(&paths, "acc1").unwrap();
        assert!(load_fallback_secret(&paths, "acc1").unwrap().is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    fn try_symlink_file(original: &Path, link: &Path) -> bool {
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(original, link).is_ok()
        }
        #[cfg(windows)]
        {
            std::os::windows::fs::symlink_file(original, link).is_ok()
        }
        #[cfg(all(not(unix), not(windows)))]
        {
            let _ = (original, link);
            false
        }
    }

    #[test]
    fn curl_args_and_config_enforce_https_get_and_stdin_secret() {
        let key = "usk_TestSecretKey_1234";
        let url = "https://api.upscale.trade/v2/markets";
        let args = build_curl_args(url);
        assert!(args.windows(2).any(|pair| pair == ["--proto", "=https"]));
        assert!(args
            .windows(2)
            .any(|pair| pair == ["--proto-redir", "=https"]));
        assert!(args.contains(&"--tlsv1.2"));
        assert!(args.windows(2).any(|pair| pair == ["--max-redirs", "0"]));
        assert!(args.windows(2).any(|pair| pair == ["--request", "GET"]));
        assert!(args.windows(2).any(|pair| pair == ["--config", "-"]));
        assert_eq!(args.last().copied(), Some(url));
        assert!(!args
            .iter()
            .any(|arg| arg.contains("Authorization") || arg.contains("usk_")));

        let config = build_curl_config(key).unwrap();
        assert_eq!(
            config,
            format!("header = \"Authorization: Bearer {key}\"\n")
        );
        assert!(build_curl_config("bad_key").is_err());
        assert!(build_curl_config("usk_newline\n123456").is_err());
    }

    #[test]
    fn stderr_secret_scrubbing_redacts_secrets_and_handles_empty_stderr() {
        let key = "usk_SecretToken_9999";
        let err = format_curl_connect_error(
            "  curl: (22) Authorization: Bearer usk_SecretToken_9999 failed for usk_SecretToken_9999  ",
            key,
        );
        assert!(!err.contains(key));
        assert_eq!(
            err,
            "Не удалось подключиться к Upscale: curl: (22) Authorization: Bearer *** failed for ***"
        );
        assert_eq!(
            format_curl_connect_error("   \n\t ", key),
            "Не удалось подключиться к Upscale."
        );
        assert_eq!(scrub_secret("unchanged", ""), "unchanged");
    }

    #[test]
    fn fallback_secret_handles_overwrite_invalid_content_symlinks_and_permissions() {
        let (dir, paths) = temp_paths("secret-edge");
        let first_key = "usk_FirstKey_111111";
        let second_key = "usk_SecondKey_22222";

        store_fallback_secret(&paths, "acc-over", first_key).unwrap();
        store_fallback_secret(&paths, "acc-over", second_key).unwrap();
        assert_eq!(
            load_fallback_secret(&paths, "acc-over").unwrap().as_deref(),
            Some(second_key)
        );
        let secret_path = secret_fallback_path(&paths, "acc-over");
        let leftover_tmps: Vec<String> = fs::read_dir(secrets_dir(&paths))
            .unwrap()
            .filter_map(Result::ok)
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with(".tj-") && name.ends_with(".tmp"))
            .collect();
        assert!(leftover_tmps.is_empty());

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let dir_mode = fs::metadata(secrets_dir(&paths))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            let file_mode = fs::metadata(&secret_path).unwrap().permissions().mode() & 0o777;
            assert_eq!(dir_mode, 0o700);
            assert_eq!(file_mode, 0o600);
        }

        // Non-UTF-8 / corrupt ciphertext must return an error.
        let corrupt_path = secret_fallback_path(&paths, "acc-corrupt");
        fs::write(&corrupt_path, [0xFF, 0xFE, 0x00]).unwrap();
        assert!(load_fallback_secret(&paths, "acc-corrupt").is_err());

        // Invalid key format stored in fallback yields Ok(None) rather than returning an unsafe key.
        store_fallback_secret(&paths, "acc-badfmt", "not-a-valid-usk-key").unwrap();
        assert_eq!(load_fallback_secret(&paths, "acc-badfmt").unwrap(), None);

        // Oversized fallback file is rejected by read_private_file.
        let big_path = secret_fallback_path(&paths, "acc-big");
        fs::write(&big_path, vec![b'a'; 17 * 1024]).unwrap();
        assert!(read_private_file(&big_path).is_err());

        // Symlinked secret file must be rejected by read_private_file.
        let link_path = secret_fallback_path(&paths, "acc-link");
        if try_symlink_file(&secret_path, &link_path) {
            assert!(read_private_file(&link_path).is_err());
        }

        // Deleting an existing or already-missing key succeeds idempotently.
        delete_fallback_secret(&paths, "acc-over").unwrap();
        delete_fallback_secret(&paths, "acc-over").unwrap();
        assert_eq!(load_fallback_secret(&paths, "acc-over").unwrap(), None);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn secret_cache_serves_cached_key_and_invalidates_conditionally() {
        let (dir, paths) = temp_paths("secret-cache");
        let key = "usk_CacheTest_123456";
        store_fallback_secret(&paths, "acc-cache", key).unwrap();

        let _guard = super::super::lock_or_recover(&UPSCALE_SECRET_LOCK);
        assert_eq!(
            load_secret_cached(&paths, "acc-cache").unwrap().as_deref(),
            Some(key)
        );
        // Remove the backing file; cache must still serve the verified key.
        delete_fallback_secret(&paths, "acc-cache").unwrap();
        assert_eq!(
            load_secret_cached(&paths, "acc-cache").unwrap().as_deref(),
            Some(key)
        );
        // Conditional invalidation with a different key must leave cache intact.
        invalidate_secret_cache(&paths, "acc-cache", Some("usk_OtherKey_999999"));
        assert_eq!(
            load_secret_cached(&paths, "acc-cache").unwrap().as_deref(),
            Some(key)
        );
        // Matching invalidation clears cache and falls back to disk (now empty).
        invalidate_secret_cache(&paths, "acc-cache", Some(key));
        assert_eq!(load_secret_cached(&paths, "acc-cache").unwrap(), None);
        drop(_guard);

        let _ = fs::remove_dir_all(&dir);
    }
}
