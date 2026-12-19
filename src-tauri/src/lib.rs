use base64::Engine as _;
#[cfg(any(target_os = "macos", test))]
use serde::Deserialize;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::{BufWriter, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
#[cfg(target_os = "macos")]
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{Manager, State};

mod upscale;

const MAX_STORAGE_BYTES: usize = 100 * 1024 * 1024;
const MAX_SCREENSHOT_BYTES: usize = 6 * 1024 * 1024;
const MAX_SCREENSHOT_B64_LEN: usize = MAX_SCREENSHOT_BYTES.div_ceil(3) * 4;
const MAX_DIRECT_DOWNLOAD_BYTES: usize = 128 * 1024 * 1024;
const MAX_STAGED_DOWNLOAD_BYTES: u64 = 512 * 1024 * 1024;
const MAX_STAGED_DOWNLOADS: usize = 16;
const STAGED_DOWNLOAD_TTL: Duration = Duration::from_secs(15 * 60);
const MAX_AUTO_BACKUPS: usize = 20;
const MAX_MANUAL_BACKUPS: usize = 20;
const BACKUP_INTERVAL: Duration = Duration::from_secs(10 * 60);
// A screenshot is written just before the journal that references it. Keep a
// grace period so a scan cannot offer a brand-new file for deletion while the
// journal save is still in flight.
const UNUSED_SCREENSHOT_GRACE_MS: u64 = 10 * 60 * 1000;

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Clone)]
struct StorePaths {
    data_dir: PathBuf,
    journal: PathBuf,
    previous: PathBuf,
    backups: PathBuf,
    screenshots: PathBuf,
}

struct StagedDownload {
    target_path: PathBuf,
    temp_path: PathBuf,
    writer: Option<BufWriter<fs::File>>,
    written_bytes: u64,
    last_activity: Instant,
    committed: bool,
}

impl Drop for StagedDownload {
    fn drop(&mut self) {
        drop(self.writer.take());
        if !self.committed {
            let _ = fs::remove_file(&self.temp_path);
        }
    }
}

#[derive(Clone)]
struct AppState {
    paths: StorePaths,
    save_lock: Arc<Mutex<()>>,
    last_auto_backup: Arc<Mutex<Option<Instant>>>,
    staged_downloads: Arc<Mutex<HashMap<String, StagedDownload>>>,
    dialog_lock: Arc<tauri::async_runtime::Mutex<()>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BackupInfo {
    name: String,
    size: u64,
    mtime: u64,
    reason: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DataInfo {
    data_dir: String,
    journal_path: String,
    backup_dir: String,
    screenshot_dir: String,
    version: String,
    is_desktop: bool,
    platform: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UnusedScreenshot {
    name: String,
    size: u64,
    mtime: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StorageHealth {
    journal_size: u64,
    previous_size: u64,
    screenshots_size: u64,
    backups_size: u64,
    screenshots_count: usize,
    backups_count: usize,
    referenced_count: usize,
    missing_count: usize,
    unused_count: usize,
    unused_size: u64,
    unused: Vec<UnusedScreenshot>,
    warnings: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CleanupResult {
    deleted: Vec<String>,
    deleted_count: usize,
    deleted_size: u64,
    skipped_referenced: usize,
    skipped_recent: usize,
    failed: Vec<String>,
    remaining_unused: usize,
    remaining_unused_size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ScreenshotSaved {
    reference: String,
    size: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveDownloadResult {
    ok: bool,
    canceled: bool,
    path: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadBeginResult {
    ok: bool,
    canceled: bool,
    token: Option<String>,
    path: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateInfo {
    available: bool,
    current_version: String,
    version: Option<String>,
    notes: Option<String>,
    date: Option<String>,
    release_url: Option<String>,
    manual: bool,
}

#[derive(Serialize)]
struct OkResult {
    ok: bool,
}

fn lock_or_recover<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn mtime_millis(metadata: &fs::Metadata) -> u64 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

struct IsArray(bool);

impl<'de> serde::Deserialize<'de> for IsArray {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct IsArrayVisitor;

        impl<'de> serde::de::Visitor<'de> for IsArrayVisitor {
            type Value = IsArray;

            fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str("any valid JSON value")
            }

            fn visit_bool<E>(self, _: bool) -> Result<IsArray, E> {
                Ok(IsArray(false))
            }

            fn visit_i64<E>(self, _: i64) -> Result<IsArray, E> {
                Ok(IsArray(false))
            }

            fn visit_u64<E>(self, _: u64) -> Result<IsArray, E> {
                Ok(IsArray(false))
            }

            fn visit_f64<E>(self, _: f64) -> Result<IsArray, E> {
                Ok(IsArray(false))
            }

            fn visit_str<E>(self, _: &str) -> Result<IsArray, E> {
                Ok(IsArray(false))
            }

            fn visit_string<E>(self, _: String) -> Result<IsArray, E> {
                Ok(IsArray(false))
            }

            fn visit_unit<E>(self) -> Result<IsArray, E> {
                Ok(IsArray(false))
            }

            fn visit_seq<A: serde::de::SeqAccess<'de>>(
                self,
                mut seq: A,
            ) -> Result<IsArray, A::Error> {
                while seq.next_element::<serde::de::IgnoredAny>()?.is_some() {}
                Ok(IsArray(true))
            }

            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut map: A,
            ) -> Result<IsArray, A::Error> {
                while map
                    .next_entry::<serde::de::IgnoredAny, serde::de::IgnoredAny>()?
                    .is_some()
                {}
                Ok(IsArray(false))
            }
        }

        deserializer.deserialize_any(IsArrayVisitor)
    }
}

struct JournalHeaderProbe(bool);

impl<'de> serde::Deserialize<'de> for JournalHeaderProbe {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ProbeVisitor;

        impl<'de> serde::de::Visitor<'de> for ProbeVisitor {
            type Value = JournalHeaderProbe;

            fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str("a JSON object")
            }

            fn visit_bool<E>(self, _: bool) -> Result<JournalHeaderProbe, E> {
                Ok(JournalHeaderProbe(false))
            }

            fn visit_i64<E>(self, _: i64) -> Result<JournalHeaderProbe, E> {
                Ok(JournalHeaderProbe(false))
            }

            fn visit_u64<E>(self, _: u64) -> Result<JournalHeaderProbe, E> {
                Ok(JournalHeaderProbe(false))
            }

            fn visit_f64<E>(self, _: f64) -> Result<JournalHeaderProbe, E> {
                Ok(JournalHeaderProbe(false))
            }

            fn visit_str<E>(self, _: &str) -> Result<JournalHeaderProbe, E> {
                Ok(JournalHeaderProbe(false))
            }

            fn visit_string<E>(self, _: String) -> Result<JournalHeaderProbe, E> {
                Ok(JournalHeaderProbe(false))
            }

            fn visit_unit<E>(self) -> Result<JournalHeaderProbe, E> {
                Ok(JournalHeaderProbe(false))
            }

            fn visit_seq<A: serde::de::SeqAccess<'de>>(
                self,
                mut seq: A,
            ) -> Result<JournalHeaderProbe, A::Error> {
                while seq.next_element::<serde::de::IgnoredAny>()?.is_some() {}
                Ok(JournalHeaderProbe(false))
            }

            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut map: A,
            ) -> Result<JournalHeaderProbe, A::Error> {
                let mut trades = false;
                let mut notes = false;
                let mut accounts = false;
                while let Some(key) = map.next_key::<String>()? {
                    match key.as_str() {
                        "trades" => trades = map.next_value::<IsArray>()?.0,
                        "notes" => notes = map.next_value::<IsArray>()?.0,
                        "accounts" => accounts = map.next_value::<IsArray>()?.0,
                        _ => {
                            map.next_value::<serde::de::IgnoredAny>()?;
                        }
                    }
                }
                Ok(JournalHeaderProbe((trades && notes) || accounts))
            }
        }

        deserializer.deserialize_any(ProbeVisitor)
    }
}

fn validate_raw(raw: &str) -> Result<(), String> {
    if raw.len() > MAX_STORAGE_BYTES {
        return Err("Файл журнала слишком большой (более 100 МБ).".to_string());
    }
    let probe: JournalHeaderProbe = serde_json::from_str(raw)
        .map_err(|_| "Данные журнала не являются корректным JSON.".to_string())?;
    if !probe.0 {
        return Err("Неожиданная структура журнала.".to_string());
    }
    Ok(())
}

fn unique_temp_path(path: &Path) -> PathBuf {
    let counter = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    path.with_file_name(format!(
        ".tj-{}-{}-{}.tmp",
        std::process::id(),
        now_millis(),
        counter
    ))
}

fn rename_with_retry(from: &Path, to: &Path) -> std::io::Result<()> {
    #[cfg(target_os = "windows")]
    {
        const BACKOFFS_MS: [u64; 4] = [15, 35, 70, 120];
        for delay_ms in BACKOFFS_MS {
            match fs::rename(from, to) {
                Ok(()) => return Ok(()),
                Err(error) => {
                    let retryable = error.kind() == ErrorKind::PermissionDenied
                        || matches!(error.raw_os_error(), Some(5 | 32));
                    if !retryable {
                        return Err(error);
                    }
                    std::thread::sleep(Duration::from_millis(delay_ms));
                }
            }
        }
        fs::rename(from, to)
    }

    #[cfg(not(target_os = "windows"))]
    {
        fs::rename(from, to)
    }
}

fn read_regular_file_bytes(path: &Path, max_bytes: usize) -> std::io::Result<Vec<u8>> {
    let meta = fs::symlink_metadata(path)?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(std::io::Error::new(
            ErrorKind::InvalidInput,
            "Файл не является обычным файлом.",
        ));
    }
    if meta.len() > max_bytes as u64 {
        return Err(std::io::Error::new(
            ErrorKind::InvalidData,
            format!("Файл превышает допустимый размер ({max_bytes} байт)."),
        ));
    }
    let file = fs::File::open(path)?;
    let mut bytes = Vec::with_capacity(meta.len().min(max_bytes as u64) as usize);
    file.take((max_bytes + 1) as u64).read_to_end(&mut bytes)?;
    if bytes.len() > max_bytes {
        return Err(std::io::Error::new(
            ErrorKind::InvalidData,
            format!("Файл превышает допустимый размер ({max_bytes} байт)."),
        ));
    }
    Ok(bytes)
}

fn read_regular_file_string(path: &Path, max_bytes: usize) -> std::io::Result<String> {
    let bytes = read_regular_file_bytes(path, max_bytes)?;
    String::from_utf8(bytes).map_err(|_| {
        std::io::Error::new(ErrorKind::InvalidData, "Файл не является корректным UTF-8.")
    })
}

fn write_atomic(path: &Path, content: &[u8]) -> std::io::Result<()> {
    if let Some(directory) = path.parent() {
        fs::create_dir_all(directory)?;
    }

    let temp_path = unique_temp_path(path);

    let write_result = (|| -> std::io::Result<()> {
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp_path)?;
        file.write_all(content)?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(error) = write_result {
        let _ = fs::remove_file(&temp_path);
        return Err(error);
    }

    match rename_with_retry(&temp_path, path) {
        Ok(()) => Ok(()),
        Err(error) => {
            // Never fall back to copying over the live file: a failed copy can
            // leave a half-written journal. The old file is still intact.
            let _ = fs::remove_file(&temp_path);
            Err(error)
        }
    }
}

fn read_journal(path: &Path) -> Result<Option<String>, String> {
    match read_regular_file_string(path, MAX_STORAGE_BYTES) {
        Ok(raw) => Ok(Some(raw)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("Не удалось прочитать файл журнала: {error}")),
    }
}

fn load_journal(state: &AppState) -> Result<Option<String>, String> {
    let _guard = lock_or_recover(&state.save_lock);
    read_journal(&state.paths.journal)
}

fn backup_reason(name: &str) -> String {
    for reason in ["before-restore", "removed", "manual", "smoke", "auto"] {
        if name.ends_with(&format!("-{reason}.json")) {
            return reason.to_string();
        }
    }
    "backup".to_string()
}

fn is_manual_backup_reason(reason: &str) -> bool {
    matches!(reason, "manual" | "before-restore" | "removed")
}

fn unique_backup_path(backup_dir: &Path, reason: &str) -> PathBuf {
    let safe_reason: String = reason
        .chars()
        .filter(|character| {
            character.is_ascii_alphanumeric() || *character == '-' || *character == '_'
        })
        .take(24)
        .collect();
    let reason = if safe_reason.is_empty() {
        "backup".to_string()
    } else {
        safe_reason
    };

    let timestamp = now_millis();
    let mut index = 0u32;
    loop {
        let name = if index == 0 {
            format!("journal-{timestamp}-{reason}.json")
        } else {
            format!("journal-{timestamp}-{index}-{reason}.json")
        };
        let path = backup_dir.join(name);
        if !path.exists() {
            return path;
        }
        index = index.saturating_add(1);
    }
}

fn backup_info(path: &Path) -> Option<BackupInfo> {
    let metadata = fs::symlink_metadata(path).ok()?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return None;
    }
    let file_name = path.file_name()?.to_string_lossy().to_string();
    Some(BackupInfo {
        reason: backup_reason(&file_name),
        name: file_name,
        size: metadata.len(),
        mtime: mtime_millis(&metadata),
    })
}

fn sort_newest_first<T, F>(items: &mut [T], mtime: F)
where
    F: Fn(&T) -> u64,
{
    items.sort_by_key(|item| std::cmp::Reverse(mtime(item)));
}

fn prune_backups(backup_dir: &Path) {
    let Ok(entries) = fs::read_dir(backup_dir) else {
        return;
    };

    let mut manual_files: Vec<(PathBuf, u64, String)> = Vec::new();
    let mut auto_files: Vec<(PathBuf, u64, String)> = Vec::new();
    for entry in entries.filter_map(Result::ok) {
        let path = entry.path();
        let Some(name) = path.file_name().map(|n| n.to_string_lossy().to_string()) else {
            continue;
        };
        if !name.starts_with("journal-") || !name.ends_with(".json") {
            continue;
        }
        let Ok(metadata) = fs::symlink_metadata(&path) else {
            continue;
        };
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            continue;
        }
        let item = (path, mtime_millis(&metadata), name.clone());
        if is_manual_backup_reason(&backup_reason(&name)) {
            manual_files.push(item);
        } else {
            auto_files.push(item);
        }
    }

    let sort_desc = |files: &mut Vec<(PathBuf, u64, String)>| {
        files.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.2.cmp(&a.2)));
    };
    sort_desc(&mut manual_files);
    sort_desc(&mut auto_files);
    for (path, _, _) in manual_files.into_iter().skip(MAX_MANUAL_BACKUPS) {
        let _ = fs::remove_file(path);
    }
    for (path, _, _) in auto_files.into_iter().skip(MAX_AUTO_BACKUPS) {
        let _ = fs::remove_file(path);
    }
}

fn make_backup_ex(
    paths: &StorePaths,
    reason: &str,
    raw: &str,
    force: bool,
    prune: bool,
    last_auto_backup: &Mutex<Option<Instant>>,
) -> Result<Option<BackupInfo>, String> {
    if !force {
        let last = lock_or_recover(last_auto_backup);
        if let Some(previous) = *last {
            if previous.elapsed() < BACKUP_INTERVAL {
                return Ok(None);
            }
        }
    }

    fs::create_dir_all(&paths.backups)
        .map_err(|error| format!("Не удалось создать папку резервных копий: {error}"))?;
    let target = unique_backup_path(&paths.backups, reason);
    write_atomic(&target, raw.as_bytes())
        .map_err(|error| format!("Не удалось создать резервную копию: {error}"))?;

    if !force {
        *lock_or_recover(last_auto_backup) = Some(Instant::now());
    }
    if prune {
        prune_backups(&paths.backups);
    }

    Ok(backup_info(&target))
}

fn make_backup(
    paths: &StorePaths,
    reason: &str,
    raw: &str,
    force: bool,
    last_auto_backup: &Mutex<Option<Instant>>,
) -> Result<Option<BackupInfo>, String> {
    make_backup_ex(paths, reason, raw, force, true, last_auto_backup)
}

fn save_journal(state: &AppState, raw: String) -> Result<usize, String> {
    validate_raw(&raw)?;
    let _guard = lock_or_recover(&state.save_lock);

    fs::create_dir_all(&state.paths.data_dir)
        .map_err(|error| format!("Не удалось создать папку данных: {error}"))?;

    if let Ok(old_raw) = read_regular_file_string(&state.paths.journal, MAX_STORAGE_BYTES) {
        if validate_raw(&old_raw).is_ok() {
            if let Err(error) = write_atomic(&state.paths.previous, old_raw.as_bytes()) {
                eprintln!("TradeJournal: не удалось обновить предыдущую версию: {error}");
            }
            if let Err(error) = make_backup(
                &state.paths,
                "auto",
                &old_raw,
                false,
                &state.last_auto_backup,
            ) {
                eprintln!("TradeJournal: не удалось создать автоматическую копию: {error}");
            }
        }
    }

    let size = raw.len();
    write_atomic(&state.paths.journal, raw.as_bytes())
        .map_err(|error| format!("Не удалось записать файл журнала: {error}"))?;
    Ok(size)
}

fn create_manual_backup(state: &AppState) -> Result<BackupInfo, String> {
    let _guard = lock_or_recover(&state.save_lock);
    let raw = read_journal(&state.paths.journal)?
        .ok_or_else(|| "Файл журнала ещё не создан.".to_string())?;
    validate_raw(&raw)?;
    make_backup(&state.paths, "manual", &raw, true, &state.last_auto_backup)?
        .ok_or_else(|| "Не удалось создать резервную копию.".to_string())
}

fn list_backups(state: &AppState) -> Result<Vec<BackupInfo>, String> {
    let _guard = lock_or_recover(&state.save_lock);
    fs::create_dir_all(&state.paths.backups)
        .map_err(|error| format!("Не удалось создать папку резервных копий: {error}"))?;
    let entries = fs::read_dir(&state.paths.backups)
        .map_err(|error| format!("Не удалось прочитать список копий: {error}"))?;

    let mut backups: Vec<BackupInfo> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().to_string();
            if !valid_backup_name(&name) {
                return None;
            }
            backup_info(&entry.path())
        })
        .collect();

    sort_newest_first(&mut backups, |backup| backup.mtime);
    backups.truncate(50);
    Ok(backups)
}

fn valid_backup_name(name: &str) -> bool {
    if name.len() > 128 {
        return false;
    }
    let Some(rest) = name
        .strip_prefix("journal-")
        .and_then(|value| value.strip_suffix(".json"))
    else {
        return false;
    };
    !rest.is_empty()
        && rest
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn restore_backup(state: &AppState, name: &str) -> Result<String, String> {
    if !valid_backup_name(name) {
        return Err("Некорректное имя резервной копии.".to_string());
    }

    let _guard = lock_or_recover(&state.save_lock);
    let source = state.paths.backups.join(name);
    let raw = read_regular_file_string(&source, MAX_STORAGE_BYTES)
        .map_err(|_| "Резервная копия не найдена или повреждена.".to_string())?;
    validate_raw(&raw)?;

    fs::create_dir_all(&state.paths.data_dir)
        .map_err(|error| format!("Не удалось создать папку данных: {error}"))?;

    let mut created_before_restore = false;
    if let Ok(current) = read_regular_file_string(&state.paths.journal, MAX_STORAGE_BYTES) {
        // On the recovery screen the current journal is usually corrupt. Do not
        // copy it into journal.previous.json or the backup list: that would make
        // the "previous version" button and the backup list point at bad data.
        if validate_raw(&current).is_ok() {
            if let Err(error) = write_atomic(&state.paths.previous, current.as_bytes()) {
                eprintln!("TradeJournal: не удалось обновить предыдущую версию: {error}");
            }
            if make_backup_ex(
                &state.paths,
                "before-restore",
                &current,
                true,
                false,
                &state.last_auto_backup,
            )
            .is_ok()
            {
                created_before_restore = true;
            }
        }
    }

    write_atomic(&state.paths.journal, raw.as_bytes())
        .map_err(|error| format!("Не удалось восстановить копию: {error}"))?;
    if created_before_restore {
        prune_backups(&state.paths.backups);
    }
    Ok(raw)
}

fn restore_previous(state: &AppState) -> Result<String, String> {
    let _guard = lock_or_recover(&state.save_lock);
    let raw = read_regular_file_string(&state.paths.previous, MAX_STORAGE_BYTES)
        .map_err(|_| "Предыдущая версия журнала не найдена.".to_string())?;
    validate_raw(&raw)?;

    fs::create_dir_all(&state.paths.data_dir)
        .map_err(|error| format!("Не удалось создать папку данных: {error}"))?;

    let mut created_before_restore = false;
    if let Ok(current) = read_regular_file_string(&state.paths.journal, MAX_STORAGE_BYTES) {
        if validate_raw(&current).is_ok()
            && make_backup_ex(
                &state.paths,
                "before-restore",
                &current,
                true,
                false,
                &state.last_auto_backup,
            )
            .is_ok()
        {
            created_before_restore = true;
        }
    }

    write_atomic(&state.paths.journal, raw.as_bytes())
        .map_err(|error| format!("Не удалось восстановить предыдущую версию: {error}"))?;
    if created_before_restore {
        prune_backups(&state.paths.backups);
    }
    Ok(raw)
}

fn clear_journal(state: &AppState) -> Result<(), String> {
    let _guard = lock_or_recover(&state.save_lock);
    let raw = match read_regular_file_string(&state.paths.journal, MAX_STORAGE_BYTES) {
        Ok(raw) => Some(raw),
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(_) => None,
    };
    let is_valid = raw
        .as_deref()
        .is_some_and(|text| validate_raw(text).is_ok());

    let target = if is_valid {
        fs::create_dir_all(&state.paths.backups)
            .map_err(|error| format!("Не удалось создать папку резервных копий: {error}"))?;
        unique_backup_path(&state.paths.backups, "removed")
    } else {
        // Keep unreadable or corrupt files out of backups/ so backup lists and
        // storage health scans do not fail or offer broken files for restore.
        let corrupt_dir = state.paths.data_dir.join("corrupt");
        fs::create_dir_all(&corrupt_dir)
            .map_err(|error| format!("Не удалось создать папку повреждённых файлов: {error}"))?;
        unique_backup_path(&corrupt_dir, "corrupt")
    };

    match rename_with_retry(&state.paths.journal, &target) {
        Ok(()) => {}
        Err(_) => {
            fs::copy(&state.paths.journal, &target)
                .map_err(|error| format!("Не удалось сохранить копию перед удалением: {error}"))?;
            fs::remove_file(&state.paths.journal)
                .map_err(|error| format!("Не удалось удалить файл журнала: {error}"))?;
        }
    }

    if is_valid {
        prune_backups(&state.paths.backups);
    }
    Ok(())
}

fn is_windows_reserved_name(name: &str) -> bool {
    matches!(name.len(), 3 | 4)
        && [
            "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
            "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
        ]
        .iter()
        .any(|reserved| name.eq_ignore_ascii_case(reserved))
}

fn valid_screenshot_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && !is_windows_reserved_name(id)
        && id.chars().all(|character| {
            character.is_ascii_alphanumeric() || character == '-' || character == '_'
        })
}

fn screenshot_file_name(reference: &str) -> Option<&str> {
    let name = reference
        .strip_prefix("file:screenshots/")
        .unwrap_or(reference);
    if name.is_empty() || name.contains("..") {
        return None;
    }
    let path = Path::new(name);
    if path.file_name().and_then(|value| value.to_str()) != Some(name) {
        return None;
    }
    let extension = path.extension().and_then(|value| value.to_str())?;
    if !(extension.eq_ignore_ascii_case("jpg")
        || extension.eq_ignore_ascii_case("jpeg")
        || extension.eq_ignore_ascii_case("png")
        || extension.eq_ignore_ascii_case("webp"))
    {
        return None;
    }
    let stem = path.file_stem().and_then(|value| value.to_str())?;
    if !valid_screenshot_id(stem) {
        return None;
    }
    Some(name)
}

struct ScreenshotFile {
    name: String,
    size: u64,
    mtime: u64,
}

fn valid_screenshot_file_name(name: &str) -> bool {
    screenshot_file_name(name) == Some(name)
}

fn screenshot_reference_name(text: &str) -> Option<String> {
    // Data URLs are much longer than any valid screenshot file name. Rejecting
    // them early also keeps Path parsing away from base64 payloads.
    if text.len() > 128 {
        return None;
    }
    let candidate = text
        .strip_prefix("file:screenshots/")
        .or_else(|| text.strip_prefix("screenshots/"))
        .unwrap_or(text);
    if candidate.len() > 85 || !valid_screenshot_file_name(candidate) {
        return None;
    }
    Some(candidate.to_ascii_lowercase())
}

#[cfg(test)]
fn collect_screenshot_refs(value: &serde_json::Value, refs: &mut HashSet<String>) {
    match value {
        serde_json::Value::String(text) => {
            if let Some(name) = screenshot_reference_name(text) {
                refs.insert(name);
            }
        }
        serde_json::Value::Array(items) => {
            for item in items {
                collect_screenshot_refs(item, refs);
            }
        }
        serde_json::Value::Object(map) => {
            for item in map.values() {
                collect_screenshot_refs(item, refs);
            }
        }
        _ => {}
    }
}

struct ScreenshotRefCollector<'a>(&'a mut HashSet<String>);

impl<'de> serde::de::DeserializeSeed<'de> for ScreenshotRefCollector<'_> {
    type Value = ();

    fn deserialize<D: serde::Deserializer<'de>>(self, deserializer: D) -> Result<(), D::Error> {
        deserializer.deserialize_any(self)
    }
}

impl<'de> serde::de::Visitor<'de> for ScreenshotRefCollector<'_> {
    type Value = ();

    fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("any valid JSON value")
    }

    fn visit_bool<E>(self, _: bool) -> Result<(), E> {
        Ok(())
    }

    fn visit_i64<E>(self, _: i64) -> Result<(), E> {
        Ok(())
    }

    fn visit_u64<E>(self, _: u64) -> Result<(), E> {
        Ok(())
    }

    fn visit_f64<E>(self, _: f64) -> Result<(), E> {
        Ok(())
    }

    fn visit_unit<E>(self) -> Result<(), E> {
        Ok(())
    }

    fn visit_str<E>(self, value: &str) -> Result<(), E> {
        if let Some(name) = screenshot_reference_name(value) {
            self.0.insert(name);
        }
        Ok(())
    }

    fn visit_string<E: serde::de::Error>(self, value: String) -> Result<(), E> {
        serde::de::Visitor::visit_str(self, &value)
    }

    fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut seq: A) -> Result<(), A::Error> {
        while seq
            .next_element_seed(ScreenshotRefCollector(&mut *self.0))?
            .is_some()
        {}
        Ok(())
    }

    fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
        while map.next_key::<serde::de::IgnoredAny>()?.is_some() {
            map.next_value_seed(ScreenshotRefCollector(&mut *self.0))?;
        }
        Ok(())
    }
}

fn collect_screenshot_refs_from_str(
    raw: &str,
    refs: &mut HashSet<String>,
) -> serde_json::Result<()> {
    let mut deserializer = serde_json::Deserializer::from_str(raw);
    serde::de::DeserializeSeed::deserialize(ScreenshotRefCollector(refs), &mut deserializer)?;
    deserializer.end()
}

fn display_file_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string_lossy().to_string())
}

struct ReferencedScan {
    refs: HashSet<String>,
    warnings: Vec<String>,
    backups_size: u64,
    backups_count: usize,
}

fn scan_referenced_screenshots(paths: &StorePaths) -> ReferencedScan {
    let mut sources = vec![paths.journal.clone(), paths.previous.clone()];
    let mut warnings = Vec::new();
    let mut backups_size = 0u64;
    let mut backups_count = 0usize;
    match fs::read_dir(&paths.backups) {
        Ok(entries) => {
            for entry in entries.filter_map(Result::ok) {
                let path = entry.path();
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with("journal-") && name.ends_with(".json") {
                    if let Ok(metadata) = fs::symlink_metadata(&path) {
                        if !metadata.file_type().is_symlink() && metadata.is_file() {
                            backups_size += metadata.len();
                            backups_count += 1;
                            sources.push(path);
                        }
                    }
                }
            }
        }
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => {
            warnings.push(format!(
                "Не удалось прочитать папку резервных копий: {error}."
            ));
        }
    }

    let mut refs = HashSet::new();
    for source in sources {
        let raw = match read_regular_file_string(&source, MAX_STORAGE_BYTES) {
            Ok(raw) => raw,
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            Err(error) => {
                warnings.push(format!(
                    "Не удалось прочитать {}: {error}.",
                    display_file_name(&source)
                ));
                continue;
            }
        };
        let mut file_refs = HashSet::new();
        if collect_screenshot_refs_from_str(&raw, &mut file_refs).is_err() {
            warnings.push(format!("Файл {} повреждён.", display_file_name(&source)));
            continue;
        }
        refs.extend(file_refs);
    }
    ReferencedScan {
        refs,
        warnings,
        backups_size,
        backups_count,
    }
}

fn gather_referenced_screenshots(paths: &StorePaths) -> Result<HashSet<String>, String> {
    let scan = scan_referenced_screenshots(paths);
    if let Some(first_warning) = scan.warnings.first() {
        return Err(format!(
            "{first_warning} Очистка отменена, чтобы не удалить нужные скриншоты."
        ));
    }
    Ok(scan.refs)
}

fn list_screenshot_files(dir: &Path) -> Result<Vec<ScreenshotFile>, String> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => {
            return Err(format!("Не удалось прочитать папку скриншотов: {error}"));
        }
    };

    let mut files = Vec::new();
    for entry in entries.filter_map(Result::ok) {
        let name = entry.file_name().to_string_lossy().to_string();
        if !valid_screenshot_file_name(&name) {
            continue;
        }
        let Ok(metadata) = fs::symlink_metadata(entry.path()) else {
            continue;
        };
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            continue;
        }
        files.push(ScreenshotFile {
            name,
            size: metadata.len(),
            mtime: mtime_millis(&metadata),
        });
    }
    files.sort_by(|left, right| left.name.cmp(&right.name));
    Ok(files)
}

fn file_size(path: &Path) -> u64 {
    fs::symlink_metadata(path)
        .ok()
        .filter(|metadata| !metadata.file_type().is_symlink() && metadata.is_file())
        .map(|metadata| metadata.len())
        .unwrap_or(0)
}

#[cfg(test)]
fn backups_stats(dir: &Path) -> (u64, usize) {
    let Ok(entries) = fs::read_dir(dir) else {
        return (0, 0);
    };
    let mut size = 0u64;
    let mut count = 0usize;
    for entry in entries.filter_map(Result::ok) {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.starts_with("journal-") || !name.ends_with(".json") {
            continue;
        }
        if let Ok(metadata) = fs::symlink_metadata(entry.path()) {
            if !metadata.file_type().is_symlink() && metadata.is_file() {
                size += metadata.len();
                count += 1;
            }
        }
    }
    (size, count)
}

fn merge_protected_refs(referenced: &mut HashSet<String>, protected_refs: &[String]) {
    for raw in protected_refs.iter().take(2_000) {
        if let Some(file_name) = screenshot_file_name(raw) {
            referenced.insert(file_name.to_ascii_lowercase());
        }
    }
}

fn collect_storage_health(
    state: &AppState,
    protected_refs: &[String],
) -> Result<StorageHealth, String> {
    let _guard = lock_or_recover(&state.save_lock);
    let scan = scan_referenced_screenshots(&state.paths);
    let mut referenced = scan.refs;
    merge_protected_refs(&mut referenced, protected_refs);
    let warnings = scan.warnings;
    let files = list_screenshot_files(&state.paths.screenshots)?;

    let now = now_millis();
    let mut screenshots_size = 0u64;
    let mut unused_size = 0u64;
    let mut present = HashSet::new();
    let mut unused = Vec::new();
    for file in &files {
        screenshots_size += file.size;
        let key = file.name.to_ascii_lowercase();
        present.insert(key.clone());
        if warnings.is_empty()
            && !referenced.contains(&key)
            && now.saturating_sub(file.mtime) >= UNUSED_SCREENSHOT_GRACE_MS
        {
            unused_size += file.size;
            unused.push(UnusedScreenshot {
                name: file.name.clone(),
                size: file.size,
                mtime: file.mtime,
            });
        }
    }

    let missing_count = referenced
        .iter()
        .filter(|name| !present.contains(*name))
        .count();
    unused.sort_by(|left, right| {
        right
            .size
            .cmp(&left.size)
            .then_with(|| left.name.cmp(&right.name))
    });

    let (backups_size, backups_count) = (scan.backups_size, scan.backups_count);
    Ok(StorageHealth {
        journal_size: file_size(&state.paths.journal),
        previous_size: file_size(&state.paths.previous),
        screenshots_size,
        backups_size,
        screenshots_count: files.len(),
        backups_count,
        referenced_count: referenced.len(),
        missing_count,
        unused_count: unused.len(),
        unused_size,
        unused,
        warnings,
    })
}

fn cleanup_unused_screenshots(
    state: &AppState,
    names: Vec<String>,
    protected_refs: &[String],
) -> Result<CleanupResult, String> {
    let _guard = lock_or_recover(&state.save_lock);
    // Re-scan under the save lock: a journal save between the preview and the
    // click may have started referencing a file that was previously unused.
    let mut referenced = gather_referenced_screenshots(&state.paths)?;
    merge_protected_refs(&mut referenced, protected_refs);

    let now = now_millis();
    let mut deleted = Vec::new();
    let mut deleted_size = 0u64;
    let mut skipped_referenced = 0usize;
    let mut skipped_recent = 0usize;
    let mut failed = Vec::new();

    for name in names {
        if !valid_screenshot_file_name(&name) {
            failed.push(name);
            continue;
        }
        if referenced.contains(&name.to_ascii_lowercase()) {
            skipped_referenced += 1;
            continue;
        }
        let path = state.paths.screenshots.join(&name);
        let Ok(metadata) = fs::symlink_metadata(&path) else {
            continue;
        };
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            continue;
        }
        if now.saturating_sub(mtime_millis(&metadata)) < UNUSED_SCREENSHOT_GRACE_MS {
            skipped_recent += 1;
            continue;
        }
        match fs::remove_file(&path) {
            Ok(()) => {
                deleted_size += metadata.len();
                deleted.push(name);
            }
            Err(_) => failed.push(name),
        }
    }

    let remaining = list_screenshot_files(&state.paths.screenshots)?
        .into_iter()
        .filter(|file| {
            !referenced.contains(&file.name.to_ascii_lowercase())
                && now.saturating_sub(file.mtime) >= UNUSED_SCREENSHOT_GRACE_MS
        })
        .collect::<Vec<_>>();
    let remaining_unused_size = remaining.iter().map(|file| file.size).sum();

    Ok(CleanupResult {
        deleted_count: deleted.len(),
        deleted,
        deleted_size,
        skipped_referenced,
        skipped_recent,
        failed,
        remaining_unused: remaining.len(),
        remaining_unused_size,
    })
}

fn valid_image_magic(extension: &str, bytes: &[u8]) -> bool {
    match extension {
        "jpg" => bytes.starts_with(&[0xFF, 0xD8, 0xFF]),
        "png" => bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
        "webp" => bytes.len() >= 12 && bytes.starts_with(b"RIFF") && bytes[8..12] == b"WEBP"[..],
        _ => false,
    }
}

fn decode_screenshot_data_url(data_url: &str) -> Result<(String, Vec<u8>), String> {
    let (meta, payload) = data_url
        .split_once(',')
        .ok_or_else(|| "Некорректный формат изображения.".to_string())?;
    if !meta.starts_with("data:image/") || !meta.ends_with(";base64") {
        return Err("Поддерживаются только изображения JPEG, PNG и WebP.".to_string());
    }
    let mime = &meta[5..meta.len() - 7];
    let extension = match mime {
        "image/jpeg" | "image/jpg" => "jpg",
        "image/png" => "png",
        "image/webp" => "webp",
        _ => return Err("Поддерживаются только изображения JPEG, PNG и WebP.".to_string()),
    };
    if payload.len() > MAX_SCREENSHOT_B64_LEN {
        return Err("Скриншот слишком большой (более 6 МБ).".to_string());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(payload)
        .map_err(|_| "Не удалось декодировать изображение.".to_string())?;
    if bytes.is_empty() {
        return Err("Изображение пустое.".to_string());
    }
    if bytes.len() > MAX_SCREENSHOT_BYTES {
        return Err("Скриншот слишком большой (более 6 МБ).".to_string());
    }
    if !valid_image_magic(extension, &bytes) {
        return Err("Файл не похож на изображение JPEG, PNG или WebP.".to_string());
    }
    Ok((extension.to_string(), bytes))
}

fn save_screenshot(state: &AppState, id: &str, data_url: &str) -> Result<ScreenshotSaved, String> {
    if !valid_screenshot_id(id) {
        return Err("Некорректный идентификатор скриншота.".to_string());
    }
    let (extension, bytes) = decode_screenshot_data_url(data_url)?;
    let _guard = lock_or_recover(&state.save_lock);
    fs::create_dir_all(&state.paths.screenshots)
        .map_err(|error| format!("Не удалось создать папку скриншотов: {error}"))?;
    let file_name = format!("{id}.{extension}");
    let path = state.paths.screenshots.join(&file_name);
    write_atomic(&path, &bytes)
        .map_err(|error| format!("Не удалось сохранить скриншот: {error}"))?;
    Ok(ScreenshotSaved {
        reference: format!("file:screenshots/{file_name}"),
        size: bytes.len(),
    })
}

fn load_screenshot(state: &AppState, reference: &str) -> Result<String, String> {
    let file_name = screenshot_file_name(reference)
        .ok_or_else(|| "Некорректная ссылка на скриншот.".to_string())?;
    let path = state.paths.screenshots.join(file_name);
    let bytes = read_regular_file_bytes(&path, MAX_SCREENSHOT_BYTES).map_err(|error| {
        if error.kind() == ErrorKind::InvalidData {
            "Скриншот слишком большой.".to_string()
        } else {
            "Скриншот не найден.".to_string()
        }
    })?;
    if bytes.len() > MAX_SCREENSHOT_BYTES {
        return Err("Скриншот слишком большой.".to_string());
    }
    let extension = Path::new(file_name)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("");
    let mime = if extension.eq_ignore_ascii_case("jpg") || extension.eq_ignore_ascii_case("jpeg") {
        "image/jpeg"
    } else if extension.eq_ignore_ascii_case("png") {
        "image/png"
    } else if extension.eq_ignore_ascii_case("webp") {
        "image/webp"
    } else {
        return Err("Неподдерживаемый формат скриншота.".to_string());
    };
    let mut out = String::with_capacity(24 + bytes.len().div_ceil(3) * 4);
    out.push_str("data:");
    out.push_str(mime);
    out.push_str(";base64,");
    base64::engine::general_purpose::STANDARD.encode_string(&bytes, &mut out);
    Ok(out)
}

fn resolve_paths(app: &tauri::AppHandle) -> Result<StorePaths, Box<dyn std::error::Error>> {
    // %APPDATA%\TradeJournal on Windows, ~/Library/Application Support/TradeJournal
    // on macOS, and the XDG data directory on Linux. The app-specific folder is
    // resolved without the bundle identifier so existing Windows journals keep
    // their historical location.
    let data_dir = app
        .path()
        .data_dir()
        .map_err(|error| format!("Не удалось определить папку данных приложения: {error}"))?
        .join("TradeJournal");
    Ok(StorePaths {
        journal: data_dir.join("journal.json"),
        previous: data_dir.join("journal.previous.json"),
        backups: data_dir.join("backups"),
        screenshots: data_dir.join("screenshots"),
        data_dir,
    })
}

#[tauri::command]
async fn storage_has(state: State<'_, AppState>) -> Result<bool, String> {
    let journal_path = state.paths.journal.clone();
    tauri::async_runtime::spawn_blocking(move || journal_path.exists())
        .await
        .map_err(|error| format!("Не удалось проверить наличие журнала: {error}"))
}

#[tauri::command]
async fn storage_load(state: State<'_, AppState>) -> Result<Option<String>, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || load_journal(&state))
        .await
        .map_err(|error| format!("Не удалось выполнить чтение: {error}"))?
}

#[tauri::command]
async fn storage_save(state: State<'_, AppState>, raw: String) -> Result<usize, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || save_journal(&state, raw))
        .await
        .map_err(|error| format!("Не удалось выполнить сохранение: {error}"))?
}

#[tauri::command]
async fn storage_backup(state: State<'_, AppState>) -> Result<BackupInfo, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || create_manual_backup(&state))
        .await
        .map_err(|error| format!("Не удалось выполнить резервное копирование: {error}"))?
}

#[tauri::command]
async fn storage_list_backups(state: State<'_, AppState>) -> Result<Vec<BackupInfo>, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || list_backups(&state))
        .await
        .map_err(|error| format!("Не удалось прочитать список копий: {error}"))?
}

#[tauri::command]
async fn storage_restore(state: State<'_, AppState>, name: String) -> Result<String, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || restore_backup(&state, &name))
        .await
        .map_err(|error| format!("Не удалось выполнить восстановление: {error}"))?
}

#[tauri::command]
async fn storage_restore_previous(state: State<'_, AppState>) -> Result<String, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || restore_previous(&state))
        .await
        .map_err(|error| format!("Не удалось выполнить восстановление: {error}"))?
}

#[tauri::command]
async fn storage_clear(state: State<'_, AppState>) -> Result<(), String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || clear_journal(&state))
        .await
        .map_err(|error| format!("Не удалось выполнить очистку: {error}"))?
}

#[tauri::command]
async fn storage_health(
    state: State<'_, AppState>,
    protected_refs: Option<Vec<String>>,
) -> Result<StorageHealth, String> {
    let state = state.inner().clone();
    let protected = protected_refs.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || collect_storage_health(&state, &protected))
        .await
        .map_err(|error| format!("Не удалось проверить хранилище: {error}"))?
}

#[tauri::command]
async fn storage_cleanup_unused(
    state: State<'_, AppState>,
    names: Vec<String>,
    protected_refs: Option<Vec<String>>,
) -> Result<CleanupResult, String> {
    let state = state.inner().clone();
    let protected = protected_refs.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        cleanup_unused_screenshots(&state, names, &protected)
    })
    .await
    .map_err(|error| format!("Не удалось очистить скриншоты: {error}"))?
}

#[tauri::command]
async fn screenshot_save(
    state: State<'_, AppState>,
    id: String,
    data_url: String,
) -> Result<ScreenshotSaved, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || save_screenshot(&state, &id, &data_url))
        .await
        .map_err(|error| format!("Не удалось выполнить сохранение скриншота: {error}"))?
}

#[tauri::command]
async fn screenshot_load(state: State<'_, AppState>, reference: String) -> Result<String, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || load_screenshot(&state, &reference))
        .await
        .map_err(|error| format!("Не удалось выполнить чтение скриншота: {error}"))?
}

#[tauri::command]
fn data_info(app: tauri::AppHandle, state: State<'_, AppState>) -> DataInfo {
    DataInfo {
        data_dir: state.paths.data_dir.to_string_lossy().to_string(),
        journal_path: state.paths.journal.to_string_lossy().to_string(),
        backup_dir: state.paths.backups.to_string_lossy().to_string(),
        screenshot_dir: state.paths.screenshots.to_string_lossy().to_string(),
        version: app.package_info().version.to_string(),
        is_desktop: true,
        platform: std::env::consts::OS.to_string(),
    }
}

#[tauri::command]
fn open_data_folder(state: State<'_, AppState>) -> Result<OkResult, String> {
    fs::create_dir_all(&state.paths.data_dir)
        .map_err(|error| format!("Не удалось создать папку данных: {error}"))?;

    #[cfg(target_os = "windows")]
    let result = Command::new("explorer.exe")
        .arg(&state.paths.data_dir)
        .spawn();

    #[cfg(target_os = "macos")]
    let result = Command::new("open").arg(&state.paths.data_dir).spawn();

    #[cfg(all(unix, not(target_os = "macos")))]
    let result = Command::new("xdg-open").arg(&state.paths.data_dir).spawn();

    let mut child = result.map_err(|error| format!("Не удалось открыть папку данных: {error}"))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(OkResult { ok: true })
}

fn sanitize_download_filename(filename: &str) -> (String, Option<&'static str>) {
    let stripped: String = filename
        .chars()
        .filter(|ch| *ch != '\0' && !ch.is_control())
        .collect();
    let candidate = Path::new(&stripped)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("");
    let cleaned: String = candidate
        .chars()
        .map(|ch| {
            if matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '_'
            } else {
                ch
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() || trimmed.contains("..") {
        return ("tradejournal-download".to_string(), None);
    }

    let (raw_stem, raw_ext) = match trimmed.rsplit_once('.') {
        Some((stem, ext)) => (stem.trim().trim_matches('.'), ext.to_ascii_lowercase()),
        None => (trimmed, String::new()),
    };
    let allowed_ext = match raw_ext.as_str() {
        "json" => Some("json"),
        "csv" => Some("csv"),
        "zip" => Some("zip"),
        "pdf" => Some("pdf"),
        _ => None,
    };

    let stem_source = if raw_stem.is_empty() || is_windows_reserved_name(raw_stem) {
        "tradejournal-download"
    } else {
        raw_stem
    };
    let safe_stem: String = stem_source.chars().take(110).collect();
    match allowed_ext {
        Some(ext) => (format!("{safe_stem}.{ext}"), Some(ext)),
        None => (safe_stem, None),
    }
}

fn choose_download_path(app: &tauri::AppHandle, filename: &str) -> Option<PathBuf> {
    let (file_name, allowed_ext) = sanitize_download_filename(filename);

    let mut dialog = rfd::FileDialog::new().set_file_name(file_name);
    if let Some(main_window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&main_window);
    }
    if let Ok(download_dir) = app.path().download_dir() {
        dialog = dialog.set_directory(download_dir);
    }
    match allowed_ext {
        Some("json") => dialog = dialog.add_filter("JSON", &["json"]),
        Some("csv") => dialog = dialog.add_filter("CSV", &["csv"]),
        Some("zip") => dialog = dialog.add_filter("ZIP", &["zip"]),
        Some("pdf") => dialog = dialog.add_filter("PDF", &["pdf"]),
        _ => {}
    }

    dialog.save_file()
}

async fn choose_download_path_async(
    app: tauri::AppHandle,
    state: &AppState,
    filename: String,
) -> Result<Option<PathBuf>, String> {
    let _dialog_guard = state.dialog_lock.lock().await;
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let dialog_app = app.clone();
    app.run_on_main_thread(move || {
        let path = choose_download_path(&dialog_app, &filename);
        let _ = tx.send(path);
    })
    .map_err(|error| format!("Не удалось открыть диалог сохранения: {error}"))?;

    tauri::async_runtime::spawn_blocking(move || {
        rx.recv()
            .map_err(|error| format!("Не удалось получить путь сохранения: {error}"))
    })
    .await
    .map_err(|error| format!("Не удалось выбрать файл для сохранения: {error}"))?
}

#[tauri::command]
async fn save_download(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    filename: String,
    content: String,
) -> Result<SaveDownloadResult, String> {
    if content.len() > MAX_DIRECT_DOWNLOAD_BYTES {
        return Err("Файл слишком большой для прямого сохранения (лимит 128 МБ).".to_string());
    }
    let Some(path) = choose_download_path_async(app, state.inner(), filename).await? else {
        return Ok(SaveDownloadResult {
            ok: true,
            canceled: true,
            path: None,
        });
    };

    let saved_path = path.clone();
    tauri::async_runtime::spawn_blocking(move || write_atomic(&path, content.as_bytes()))
        .await
        .map_err(|error| format!("Не удалось выполнить сохранение файла: {error}"))?
        .map_err(|error| format!("Не удалось сохранить файл: {error}"))?;

    Ok(SaveDownloadResult {
        ok: true,
        canceled: false,
        path: Some(saved_path.to_string_lossy().to_string()),
    })
}

#[tauri::command]
async fn save_download_bytes(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    filename: String,
    content: String,
) -> Result<SaveDownloadResult, String> {
    if content.len() > MAX_DIRECT_DOWNLOAD_BYTES.div_ceil(3) * 4 {
        return Err("Файл слишком большой для прямого сохранения (лимит 128 МБ).".to_string());
    }
    let Some(path) = choose_download_path_async(app, state.inner(), filename).await? else {
        return Ok(SaveDownloadResult {
            ok: true,
            canceled: true,
            path: None,
        });
    };

    let saved_path = path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(content.as_bytes())
            .map_err(|_| "Не удалось декодировать данные файла.".to_string())?;
        if bytes.len() > MAX_DIRECT_DOWNLOAD_BYTES {
            return Err("Файл слишком большой для прямого сохранения (лимит 128 МБ).".to_string());
        }
        write_atomic(&path, &bytes)
            .map_err(|error| format!("Не удалось сохранить файл: {error}"))?;
        Ok::<(), String>(())
    })
    .await
    .map_err(|error| format!("Не удалось выполнить сохранение файла: {error}"))??;

    Ok(SaveDownloadResult {
        ok: true,
        canceled: false,
        path: Some(saved_path.to_string_lossy().to_string()),
    })
}

fn purge_expired_staged_downloads(map: &mut HashMap<String, StagedDownload>) {
    map.retain(|_, entry| entry.last_activity.elapsed() < STAGED_DOWNLOAD_TTL);
}

fn clear_all_staged_downloads(state: &AppState) {
    let mut map = lock_or_recover(&state.staged_downloads);
    map.clear();
}

fn begin_staged_download(state: &AppState, target_path: PathBuf) -> Result<String, String> {
    {
        let mut map = lock_or_recover(&state.staged_downloads);
        purge_expired_staged_downloads(&mut map);
        if map.len() >= MAX_STAGED_DOWNLOADS {
            return Err("Слишком много незавершённых операций экспорта.".to_string());
        }
    }
    if let Some(directory) = target_path.parent() {
        fs::create_dir_all(directory)
            .map_err(|error| format!("Не удалось создать папку для экспорта: {error}"))?;
    }
    let temp_path = unique_temp_path(&target_path);
    let file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&temp_path)
        .map_err(|error| format!("Не удалось подготовить файл экспорта: {error}"))?;
    let token = format!(
        "dl-{}-{}",
        std::process::id(),
        TEMP_COUNTER.fetch_add(1, Ordering::Relaxed)
    );
    let mut map = lock_or_recover(&state.staged_downloads);
    purge_expired_staged_downloads(&mut map);
    if map.len() >= MAX_STAGED_DOWNLOADS {
        drop(file);
        let _ = fs::remove_file(&temp_path);
        return Err("Слишком много незавершённых операций экспорта.".to_string());
    }
    map.insert(
        token.clone(),
        StagedDownload {
            target_path,
            temp_path,
            writer: Some(BufWriter::with_capacity(64 * 1024, file)),
            written_bytes: 0,
            last_activity: Instant::now(),
            committed: false,
        },
    );
    Ok(token)
}

fn append_staged_download_chunk(
    state: &AppState,
    token: &str,
    chunk_base64: &str,
) -> Result<(), String> {
    if chunk_base64.len() > 8 * 1024 * 1024 {
        return Err("Слишком большой фрагмент экспорта.".to_string());
    }
    {
        let mut map = lock_or_recover(&state.staged_downloads);
        purge_expired_staged_downloads(&mut map);
        if !map.contains_key(token) {
            return Err("Сессия экспорта не найдена.".to_string());
        }
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(chunk_base64.as_bytes())
        .map_err(|_| "Не удалось декодировать фрагмент файла.".to_string())?;
    let mut map = lock_or_recover(&state.staged_downloads);
    let write_res = {
        let staged = map
            .get_mut(token)
            .ok_or_else(|| "Сессия экспорта не найдена.".to_string())?;
        let next_total = staged.written_bytes.saturating_add(bytes.len() as u64);
        if next_total > MAX_STAGED_DOWNLOAD_BYTES {
            Err("Превышен максимальный размер файла экспорта (512 МБ).".to_string())
        } else if let Some(writer) = staged.writer.as_mut() {
            match writer.write_all(&bytes) {
                Ok(()) => {
                    staged.written_bytes = next_total;
                    staged.last_activity = Instant::now();
                    Ok(())
                }
                Err(error) => Err(format!("Не удалось записать фрагмент файла: {error}")),
            }
        } else {
            Err("Файл экспорта уже закрыт.".to_string())
        }
    };
    if let Err(err) = write_res {
        // Removing from map invokes Drop, closing the handle and removing the .tmp file.
        map.remove(token);
        return Err(err);
    }
    Ok(())
}

fn finish_staged_download(state: &AppState, token: &str) -> Result<String, String> {
    let mut staged = {
        let mut map = lock_or_recover(&state.staged_downloads);
        purge_expired_staged_downloads(&mut map);
        map.remove(token)
            .ok_or_else(|| "Сессия экспорта не найдена.".to_string())?
    };

    let finish_result = (|| -> std::io::Result<()> {
        if let Some(mut writer) = staged.writer.take() {
            writer.flush()?;
            let file = writer
                .into_inner()
                .map_err(std::io::IntoInnerError::into_error)?;
            file.sync_all()?;
        }
        rename_with_retry(&staged.temp_path, &staged.target_path)?;
        Ok(())
    })();

    if let Err(error) = finish_result {
        return Err(format!("Не удалось завершить сохранение файла: {error}"));
    }

    staged.committed = true;
    Ok(staged.target_path.to_string_lossy().to_string())
}

fn abort_staged_download(state: &AppState, token: &str) {
    let mut map = lock_or_recover(&state.staged_downloads);
    let _ = map.remove(token);
}

#[tauri::command]
async fn save_download_begin(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    filename: String,
) -> Result<DownloadBeginResult, String> {
    let Some(path) = choose_download_path_async(app, state.inner(), filename).await? else {
        return Ok(DownloadBeginResult {
            ok: true,
            canceled: true,
            token: None,
            path: None,
        });
    };

    let saved_path = path.to_string_lossy().to_string();
    let state = state.inner().clone();
    let token = tauri::async_runtime::spawn_blocking(move || begin_staged_download(&state, path))
        .await
        .map_err(|error| format!("Не удалось подготовить экспорт: {error}"))??;

    Ok(DownloadBeginResult {
        ok: true,
        canceled: false,
        token: Some(token),
        path: Some(saved_path),
    })
}

#[tauri::command]
async fn save_download_chunk(
    state: State<'_, AppState>,
    token: String,
    chunk: String,
) -> Result<OkResult, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        append_staged_download_chunk(&state, &token, &chunk)
    })
    .await
    .map_err(|error| format!("Не удалось записать данные экспорта: {error}"))??;
    Ok(OkResult { ok: true })
}

#[tauri::command]
async fn save_download_finish(
    state: State<'_, AppState>,
    token: String,
) -> Result<SaveDownloadResult, String> {
    let state = state.inner().clone();
    let path = tauri::async_runtime::spawn_blocking(move || finish_staged_download(&state, &token))
        .await
        .map_err(|error| format!("Не удалось завершить сохранение файла: {error}"))??;
    Ok(SaveDownloadResult {
        ok: true,
        canceled: false,
        path: Some(path),
    })
}

#[tauri::command]
async fn save_download_abort(
    state: State<'_, AppState>,
    token: String,
) -> Result<OkResult, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || abort_staged_download(&state, &token))
        .await
        .map_err(|error| format!("Не удалось отменить экспорт: {error}"))?;
    Ok(OkResult { ok: true })
}

const GITHUB_RELEASES_BASE: &str = "https://github.com/FamaSALO/tradejournal/releases";
#[cfg(target_os = "macos")]
const MACOS_LATEST_MANIFEST_URL: &str =
    "https://github.com/FamaSALO/tradejournal/releases/latest/download/latest.json";

fn is_allowed_release_url(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.len() > 256
        || !trimmed
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, ':' | '/' | '.' | '_' | '-'))
    {
        return false;
    }
    if trimmed == format!("{GITHUB_RELEASES_BASE}/latest") {
        return true;
    }
    let tag_prefix = format!("{GITHUB_RELEASES_BASE}/tag/");
    let Some(tag) = trimmed.strip_prefix(&tag_prefix) else {
        return false;
    };
    if tag.is_empty() || tag.contains('/') || tag.contains("..") {
        return false;
    }
    let Some((major, minor, patch)) = parse_semver(tag) else {
        return false;
    };
    trimmed == format!("{GITHUB_RELEASES_BASE}/tag/v{major}.{minor}.{patch}")
}

fn parse_semver(value: &str) -> Option<(u64, u64, u64)> {
    let clean = value.trim().trim_start_matches(['v', 'V']);
    if clean.is_empty() || clean.contains(['-', '+']) {
        return None;
    }
    let mut parts = clean.split('.');
    let major_s = parts.next()?;
    let minor_s = parts.next()?;
    let patch_s = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    if [major_s, minor_s, patch_s]
        .iter()
        .any(|part| part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()))
    {
        return None;
    }
    let major = major_s.parse::<u64>().ok()?;
    let minor = minor_s.parse::<u64>().ok()?;
    let patch = patch_s.parse::<u64>().ok()?;
    Some((major, minor, patch))
}

#[cfg(any(target_os = "macos", test))]
fn is_newer_version(remote: &str, current: &str) -> Option<bool> {
    Some(parse_semver(remote)? > parse_semver(current)?)
}

#[cfg(any(target_os = "macos", test))]
fn release_url_for_version(version: &str) -> String {
    if let Some((major, minor, patch)) = parse_semver(version) {
        format!("{GITHUB_RELEASES_BASE}/tag/v{major}.{minor}.{patch}")
    } else {
        format!("{GITHUB_RELEASES_BASE}/latest")
    }
}

#[cfg(any(target_os = "macos", test))]
#[derive(Deserialize)]
struct LatestManifest {
    version: String,
    #[serde(default)]
    notes: Option<String>,
    #[serde(default)]
    pub_date: Option<String>,
}

#[cfg(any(target_os = "macos", test))]
fn parse_latest_manifest_for_current(
    raw: &str,
    current_version: &str,
) -> Result<UpdateInfo, String> {
    let manifest: LatestManifest = serde_json::from_str(raw)
        .map_err(|error| format!("Некорректный формат latest.json: {error}"))?;
    let Some((major, minor, patch)) = parse_semver(&manifest.version) else {
        return Err("В манифесте указана некорректная версия.".to_string());
    };
    let normalized_remote = format!("{major}.{minor}.{patch}");
    let available = is_newer_version(&normalized_remote, current_version)
        .ok_or_else(|| "Не удалось сравнить версии приложения.".to_string())?;
    Ok(UpdateInfo {
        available,
        current_version: current_version.to_string(),
        version: if available {
            Some(normalized_remote.clone())
        } else {
            None
        },
        notes: if available { manifest.notes } else { None },
        date: if available { manifest.pub_date } else { None },
        release_url: Some(if available {
            release_url_for_version(&normalized_remote)
        } else {
            format!("{GITHUB_RELEASES_BASE}/latest")
        }),
        manual: true,
    })
}

#[cfg(any(target_os = "macos", test))]
const MAX_MANIFEST_BYTES: usize = 64 * 1024;

#[cfg(any(target_os = "macos", test))]
fn read_limited_utf8<R: Read>(reader: R, max_bytes: usize) -> Result<String, String> {
    let mut buf = Vec::new();
    reader
        .take((max_bytes + 1) as u64)
        .read_to_end(&mut buf)
        .map_err(|error| format!("Не удалось прочитать ответ сервера обновлений: {error}"))?;
    if buf.len() > max_bytes {
        return Err(format!(
            "Ответ сервера обновлений слишком большой (лимит {max_bytes} байт)."
        ));
    }
    String::from_utf8(buf).map_err(|_| "Ответ сервера обновлений не является UTF-8.".to_string())
}

#[cfg(target_os = "macos")]
async fn check_macos_update(current_version: String) -> Result<UpdateInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut child = Command::new("/usr/bin/curl")
            .args([
                "--proto",
                "=https",
                "--proto-redir",
                "=https",
                "--tlsv1.2",
                "--max-redirs",
                "5",
                "-fsSL",
                "--max-time",
                "10",
                MACOS_LATEST_MANIFEST_URL,
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| format!("Не удалось запустить проверку обновлений: {error}"))?;

        let Some(stdout) = child.stdout.take() else {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Не удалось открыть поток ответа проверки обновлений.".to_string());
        };
        let stderr = child.stderr.take();
        let body_result = read_limited_utf8(stdout, MAX_MANIFEST_BYTES);
        if body_result.is_err() {
            let _ = child.kill();
        }
        let stderr_text = stderr
            .map(|err_pipe| {
                let mut err_buf = Vec::new();
                let _ = err_pipe.take(4096).read_to_end(&mut err_buf);
                String::from_utf8_lossy(&err_buf).trim().to_string()
            })
            .unwrap_or_default();

        let status = child
            .wait()
            .map_err(|error| format!("Не удалось завершить проверку обновлений: {error}"))?;

        if !status.success() {
            return Err(if stderr_text.is_empty() {
                format!("Сервер обновлений вернул код {status}")
            } else {
                format!("Не удалось проверить обновления: {stderr_text}")
            });
        }
        let body = body_result?;
        parse_latest_manifest_for_current(&body, &current_version)
    })
    .await
    .map_err(|error| format!("Сбой фоновой проверки обновлений: {error}"))?
}

fn open_external_url(url: &str) -> Result<(), String> {
    let trimmed = url.trim();
    if !is_allowed_release_url(trimmed) {
        return Err(
            "Разрешены только ссылки на страницу релизов TradeJournal на GitHub.".to_string(),
        );
    }

    #[cfg(target_os = "windows")]
    let result = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", trimmed])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
    };

    #[cfg(target_os = "macos")]
    let result = Command::new("open").arg(trimmed).spawn();

    #[cfg(all(unix, not(target_os = "macos")))]
    let result = Command::new("xdg-open").arg(trimmed).spawn();

    let mut child =
        result.map_err(|error| format!("Не удалось открыть страницу релиза: {error}"))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[tauri::command]
fn open_release_page(url: Option<String>) -> Result<OkResult, String> {
    let target = url
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| format!("{GITHUB_RELEASES_BASE}/latest"));
    open_external_url(&target)?;
    Ok(OkResult { ok: true })
}

#[tauri::command]
async fn update_check(app: tauri::AppHandle) -> Result<UpdateInfo, String> {
    let current_version = app.package_info().version.to_string();

    #[cfg(target_os = "macos")]
    {
        check_macos_update(current_version).await
    }

    #[cfg(not(target_os = "macos"))]
    {
        use tauri_plugin_updater::UpdaterExt;

        let updater = app
            .updater()
            .map_err(|error| format!("Не удалось подготовить проверку обновлений: {error}"))?;
        let update = updater
            .check()
            .await
            .map_err(|error| format!("Не удалось проверить обновления: {error}"))?;

        match update {
            Some(update) => Ok(UpdateInfo {
                available: true,
                current_version: update.current_version,
                version: Some(update.version),
                notes: update.body,
                date: update.date.map(|date| date.to_string()),
                release_url: None,
                manual: false,
            }),
            None => Ok(UpdateInfo {
                available: false,
                current_version,
                version: None,
                notes: None,
                date: None,
                release_url: None,
                manual: false,
            }),
        }
    }
}

#[tauri::command]
async fn update_install(app: tauri::AppHandle) -> Result<OkResult, String> {
    #[cfg(target_os = "macos")]
    {
        let current_version = app.package_info().version.to_string();
        let info = check_macos_update(current_version).await?;
        if !info.available {
            return Err(
                "Обновление не найдено. Возможно, установлена последняя версия.".to_string(),
            );
        }
        let target = info
            .release_url
            .unwrap_or_else(|| format!("{GITHUB_RELEASES_BASE}/latest"));
        open_external_url(&target)?;
        Ok(OkResult { ok: true })
    }

    #[cfg(not(target_os = "macos"))]
    {
        use tauri_plugin_updater::UpdaterExt;

        let updater = app
            .updater()
            .map_err(|error| format!("Не удалось подготовить установку обновления: {error}"))?;
        let update = updater
            .check()
            .await
            .map_err(|error| format!("Не удалось проверить обновления: {error}"))?;
        let Some(update) = update else {
            return Err(
                "Обновление не найдено. Возможно, установлена последняя версия.".to_string(),
            );
        };

        update
            .download_and_install(|_chunk_length, _content_length| {}, || {})
            .await
            .map_err(|error| format!("Не удалось установить обновление: {error}"))?;

        Ok(OkResult { ok: true })
    }
}

pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(not(target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    builder
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .setup(|app| {
            let paths = resolve_paths(app.handle())?;
            fs::create_dir_all(&paths.data_dir)?;
            fs::create_dir_all(&paths.backups)?;
            fs::create_dir_all(&paths.screenshots)?;
            app.manage(AppState {
                paths,
                save_lock: Arc::new(Mutex::new(())),
                last_auto_backup: Arc::new(Mutex::new(None)),
                staged_downloads: Arc::new(Mutex::new(HashMap::new())),
                dialog_lock: Arc::new(tauri::async_runtime::Mutex::new(())),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            storage_has,
            storage_load,
            storage_save,
            storage_backup,
            storage_list_backups,
            storage_restore,
            storage_restore_previous,
            storage_clear,
            storage_health,
            storage_cleanup_unused,
            screenshot_save,
            screenshot_load,
            data_info,
            open_data_folder,
            save_download,
            save_download_bytes,
            save_download_begin,
            save_download_chunk,
            save_download_finish,
            save_download_abort,
            open_release_page,
            update_check,
            update_install,
            upscale::upscale_status,
            upscale::upscale_save_key,
            upscale::upscale_delete_key,
            upscale::upscale_request
        ])
        .build(tauri::generate_context!())
        .expect("error while building TradeJournal")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(state) = app_handle.try_state::<AppState>() {
                    clear_all_staged_downloads(&state);
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn screenshot_references_are_collected_from_nested_journal_data() {
        let raw = json!({
            "accounts": [
                {
                    "trades": [
                        { "screenshot": "file:screenshots/abc-123.webp" },
                        { "screenshot": "data:image/png;base64,AAAA" }
                    ],
                    "notes": [
                        { "screenshot": "screenshots/note_shot.PNG" }
                    ]
                }
            ],
            "legacy": "old-shot.jpg"
        });

        let mut refs = std::collections::HashSet::new();
        collect_screenshot_refs(&raw, &mut refs);

        assert!(refs.contains("abc-123.webp"));
        assert!(refs.contains("note_shot.png"));
        assert!(refs.contains("old-shot.jpg"));
        assert_eq!(refs.len(), 3);

        let mut streamed = std::collections::HashSet::new();
        collect_screenshot_refs_from_str(&raw.to_string(), &mut streamed).unwrap();
        assert_eq!(streamed, refs);
        assert!(collect_screenshot_refs_from_str("{\"a\":1} trailing", &mut streamed).is_err());

        assert!(validate_raw(r#"{"accounts":[]}"#).is_ok());
        assert!(validate_raw(r#"{"trades":[],"notes":[]}"#).is_ok());
        assert!(validate_raw(r#"{"trades":[],"trades":1,"notes":[]}"#).is_err());
        assert!(validate_raw(r#"{"accounts":[]} trailing"#).is_err());
        assert!(validate_raw(r#"["not-an-object"]"#).is_err());
        assert!(validate_raw("{broken").is_err());
    }

    #[test]
    fn write_atomic_replaces_existing_file_and_cleans_temp_files() {
        let directory = std::env::temp_dir().join(format!(
            "tradejournal-write-atomic-{}-{}",
            std::process::id(),
            now_millis()
        ));
        fs::create_dir_all(&directory).unwrap();
        let path = directory.join("export.json");

        write_atomic(&path, b"first version").unwrap();
        write_atomic(&path, b"second version").unwrap();

        assert_eq!(fs::read_to_string(&path).unwrap(), "second version");
        let temp_files: Vec<String> = fs::read_dir(&directory)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with(".tj-") && name.ends_with(".tmp"))
            .collect();
        assert!(
            temp_files.is_empty(),
            "temporary files left: {temp_files:?}"
        );

        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn newest_backups_sort_first_and_equal_timestamps_keep_their_order() {
        let mut entries = vec![
            ("old", 10_u64),
            ("newest-a", 30_u64),
            ("middle", 20_u64),
            ("newest-b", 30_u64),
        ];

        sort_newest_first(&mut entries, |entry| entry.1);

        let names: Vec<&str> = entries.iter().map(|entry| entry.0).collect();
        assert_eq!(names, vec!["newest-a", "newest-b", "middle", "old"]);
    }

    #[test]
    fn unsafe_or_unknown_screenshot_names_are_rejected() {
        assert!(valid_screenshot_file_name("abc-123.webp"));
        assert!(valid_screenshot_file_name("ABC_123.JPG"));
        assert!(!valid_screenshot_file_name("../abc.png"));
        assert!(!valid_screenshot_file_name("folder/abc.png"));
        assert!(!valid_screenshot_file_name("abc.gif"));
        assert!(!valid_screenshot_file_name("file:screenshots/abc.png"));
        assert!(!valid_screenshot_file_name("abc.png.txt"));
        assert!(screenshot_reference_name("data:image/png;base64,AAAA").is_none());
    }

    struct TempStore {
        dir: PathBuf,
        state: AppState,
    }

    impl TempStore {
        fn new(label: &str) -> Self {
            let counter = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "tradejournal-{label}-{}-{}-{}",
                std::process::id(),
                now_millis(),
                counter
            ));
            let paths = StorePaths {
                journal: dir.join("journal.json"),
                previous: dir.join("journal.previous.json"),
                backups: dir.join("backups"),
                screenshots: dir.join("screenshots"),
                data_dir: dir.clone(),
            };
            fs::create_dir_all(&paths.backups).unwrap();
            fs::create_dir_all(&paths.screenshots).unwrap();
            let state = AppState {
                paths,
                save_lock: Arc::new(Mutex::new(())),
                last_auto_backup: Arc::new(Mutex::new(None)),
                staged_downloads: Arc::new(Mutex::new(HashMap::new())),
                dialog_lock: Arc::new(tauri::async_runtime::Mutex::new(())),
            };
            Self { dir, state }
        }
    }

    impl Drop for TempStore {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    fn sample_journal(tag: &str) -> String {
        json!({
            "version": 4,
            "accounts": [{
                "id": format!("acc-{tag}"),
                "trades": [{ "id": format!("t-{tag}"), "screenshot": "file:screenshots/kept.png" }],
                "notes": []
            }]
        })
        .to_string()
    }

    #[test]
    fn clear_journal_moves_corrupt_file_outside_backups_and_preserves_health() {
        let store = TempStore::new("clear-corrupt");
        fs::write(&store.state.paths.journal, "{broken-json").unwrap();

        clear_journal(&store.state).unwrap();

        assert!(!store.state.paths.journal.exists());
        assert!(list_backups(&store.state).unwrap().is_empty());

        let corrupt_files: Vec<String> = fs::read_dir(store.dir.join("corrupt"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(corrupt_files.len(), 1);
        assert!(corrupt_files[0].ends_with("-corrupt.json"));

        let health = collect_storage_health(&store.state, &[]).unwrap();
        assert_eq!(health.backups_count, 0);
        assert!(health.warnings.is_empty());
        let cleanup = cleanup_unused_screenshots(&store.state, vec![], &[]).unwrap();
        assert_eq!(cleanup.deleted_count, 0);
    }

    #[test]
    fn clear_journal_moves_valid_file_into_backups_removed() {
        let store = TempStore::new("clear-valid");
        let valid = sample_journal("valid");
        save_journal(&store.state, valid.clone()).unwrap();

        clear_journal(&store.state).unwrap();

        assert!(!store.state.paths.journal.exists());
        let backups = list_backups(&store.state).unwrap();
        assert_eq!(backups.len(), 1);
        assert_eq!(backups[0].reason, "removed");
        assert!(backups[0].name.ends_with("-removed.json"));
        let health = collect_storage_health(&store.state, &[]).unwrap();
        assert_eq!(health.backups_count, 1);
        assert_eq!(health.referenced_count, 1);
    }

    #[test]
    fn save_journal_skips_corrupt_previous_and_backs_up_valid_previous() {
        let store = TempStore::new("save-journal");
        fs::write(&store.state.paths.journal, "{not-valid").unwrap();

        let first = sample_journal("first");
        save_journal(&store.state, first.clone()).unwrap();

        assert!(!store.state.paths.previous.exists());
        assert!(list_backups(&store.state).unwrap().is_empty());

        let second = sample_journal("second");
        save_journal(&store.state, second.clone()).unwrap();

        assert_eq!(
            fs::read_to_string(&store.state.paths.previous).unwrap(),
            first
        );
        assert_eq!(
            fs::read_to_string(&store.state.paths.journal).unwrap(),
            second
        );
        let backups = list_backups(&store.state).unwrap();
        assert_eq!(backups.len(), 1);
        assert_eq!(backups[0].reason, "auto");
    }

    #[test]
    fn restore_backup_skips_corrupt_current_and_preserves_valid_current() {
        let store = TempStore::new("restore-backup");
        let first = sample_journal("v1");
        save_journal(&store.state, first.clone()).unwrap();
        let manual = create_manual_backup(&store.state).unwrap();

        let second = sample_journal("v2");
        save_journal(&store.state, second.clone()).unwrap();

        let restored = restore_backup(&store.state, &manual.name).unwrap();
        assert_eq!(restored, first);
        assert_eq!(
            fs::read_to_string(&store.state.paths.previous).unwrap(),
            second
        );
        assert!(list_backups(&store.state)
            .unwrap()
            .iter()
            .any(|backup| backup.reason == "before-restore"));

        fs::write(&store.state.paths.journal, "{corrupt-again").unwrap();
        restore_backup(&store.state, &manual.name).unwrap();
        assert_eq!(
            fs::read_to_string(&store.state.paths.previous).unwrap(),
            second
        );
    }

    #[test]
    fn corrupt_external_backup_reports_warning_and_blocks_cleanup() {
        let store = TempStore::new("external-corrupt");
        save_journal(&store.state, sample_journal("ok")).unwrap();
        fs::write(
            store
                .state
                .paths
                .backups
                .join("journal-external-broken.json"),
            "{bad-json",
        )
        .unwrap();

        let health = collect_storage_health(&store.state, &[]).unwrap();
        assert_eq!(health.backups_count, 1);
        assert!(health.backups_size > 0);
        assert_eq!(health.unused_count, 0);
        assert_eq!(health.warnings.len(), 1);
        assert!(health.warnings[0].contains("journal-external-broken.json"));

        let err = cleanup_unused_screenshots(&store.state, vec!["kept.png".to_string()], &[])
            .err()
            .unwrap();
        assert!(err.contains("journal-external-broken.json"));
    }

    #[test]
    fn cleanup_unused_screenshots_respects_grace_period_references_and_invalid_names() {
        let store = TempStore::new("cleanup-grace");
        save_journal(&store.state, sample_journal("clean")).unwrap();

        let kept_path = store.state.paths.screenshots.join("kept.png");
        let fresh_path = store.state.paths.screenshots.join("fresh-orphan.png");
        let old_path = store.state.paths.screenshots.join("old-orphan.png");

        fs::write(&kept_path, b"kept").unwrap();
        fs::write(&fresh_path, b"fresh").unwrap();
        fs::write(&old_path, b"old-bytes").unwrap();

        let past = std::time::SystemTime::now()
            - std::time::Duration::from_millis(UNUSED_SCREENSHOT_GRACE_MS + 60_000);
        let old_file = fs::OpenOptions::new().write(true).open(&old_path).unwrap();
        old_file.set_modified(past).unwrap();
        drop(old_file);

        let result = cleanup_unused_screenshots(
            &store.state,
            vec![
                "kept.png".to_string(),
                "fresh-orphan.png".to_string(),
                "old-orphan.png".to_string(),
                "../escape.png".to_string(),
            ],
            &[],
        )
        .unwrap();

        assert_eq!(result.skipped_referenced, 1);
        assert_eq!(result.skipped_recent, 1);
        assert_eq!(result.deleted_count, 1);
        assert_eq!(result.deleted, vec!["old-orphan.png".to_string()]);
        assert_eq!(result.deleted_size, 9);
        assert_eq!(result.failed, vec!["../escape.png".to_string()]);
        assert!(kept_path.exists());
        assert!(fresh_path.exists());
        assert!(!old_path.exists());
    }

    #[test]
    fn cleanup_unused_screenshots_protects_draft_and_form_refs() {
        let store = TempStore::new("cleanup-protected");
        save_journal(&store.state, sample_journal("clean")).unwrap();

        let draft_path = store.state.paths.screenshots.join("draft-old.png");
        fs::write(&draft_path, b"draft-bytes").unwrap();
        let past = std::time::SystemTime::now()
            - std::time::Duration::from_millis(UNUSED_SCREENSHOT_GRACE_MS + 60_000);
        let file = fs::OpenOptions::new()
            .write(true)
            .open(&draft_path)
            .unwrap();
        file.set_modified(past).unwrap();
        drop(file);

        let protected = vec![
            "file:screenshots/draft-old.png".to_string(),
            "file:screenshots/../evil.png".to_string(),
        ];
        let health = collect_storage_health(&store.state, &protected).unwrap();
        assert_eq!(health.unused_count, 0);

        let result =
            cleanup_unused_screenshots(&store.state, vec!["draft-old.png".to_string()], &protected)
                .unwrap();
        assert_eq!(result.deleted_count, 0);
        assert_eq!(result.skipped_referenced, 1);
        assert!(draft_path.exists());
    }

    #[test]
    fn decode_screenshot_data_url_validates_mime_payload_and_magic_bytes() {
        let b64 = |bytes: &[u8]| base64::engine::general_purpose::STANDARD.encode(bytes);

        let png = b"\x89PNG\r\n\x1a\nrest";
        let (ext_png, decoded_png) =
            decode_screenshot_data_url(&format!("data:image/png;base64,{}", b64(png))).unwrap();
        assert_eq!(ext_png, "png");
        assert_eq!(decoded_png, png);

        let jpg = b"\xFF\xD8\xFF\xE0data";
        let (ext_jpg, decoded_jpg) =
            decode_screenshot_data_url(&format!("data:image/jpeg;base64,{}", b64(jpg))).unwrap();
        assert_eq!(ext_jpg, "jpg");
        assert_eq!(decoded_jpg, jpg);

        let webp = b"RIFF\x00\x00\x00\x00WEBPvp8";
        let (ext_webp, decoded_webp) =
            decode_screenshot_data_url(&format!("data:image/webp;base64,{}", b64(webp))).unwrap();
        assert_eq!(ext_webp, "webp");
        assert_eq!(decoded_webp, webp);

        assert!(decode_screenshot_data_url("not-a-data-url").is_err());
        assert!(decode_screenshot_data_url("data:image/svg+xml;base64,AAAA").is_err());
        assert!(decode_screenshot_data_url("data:image/png;base64,!!!").is_err());
        assert!(decode_screenshot_data_url("data:image/png;base64,").is_err());
        assert!(
            decode_screenshot_data_url(&format!("data:image/png;base64,{}", b64(jpg))).is_err()
        );

        let too_large = vec![0x89u8; MAX_SCREENSHOT_BYTES + 1];
        assert!(
            decode_screenshot_data_url(&format!("data:image/png;base64,{}", b64(&too_large)))
                .is_err()
        );
    }

    #[test]
    fn staged_download_streams_chunks_atomically_and_cleans_up_on_abort() {
        let store = TempStore::new("staged-download");
        let target = store.dir.join("export.zip");
        let b64 = |bytes: &[u8]| base64::engine::general_purpose::STANDARD.encode(bytes);

        let token = begin_staged_download(&store.state, target.clone()).unwrap();
        append_staged_download_chunk(&store.state, &token, &b64(b"hello ")).unwrap();
        append_staged_download_chunk(&store.state, &token, &b64(b"zip world")).unwrap();
        assert!(!target.exists());

        let saved_path = finish_staged_download(&store.state, &token).unwrap();
        assert_eq!(saved_path, target.to_string_lossy().to_string());
        assert_eq!(fs::read(&target).unwrap(), b"hello zip world");

        let aborted_target = store.dir.join("aborted.zip");
        let abort_token = begin_staged_download(&store.state, aborted_target.clone()).unwrap();
        append_staged_download_chunk(&store.state, &abort_token, &b64(b"partial")).unwrap();
        abort_staged_download(&store.state, &abort_token);
        assert!(!aborted_target.exists());
    }

    #[test]
    fn macos_update_manifest_parses_semver_and_builds_release_url() {
        let newer = parse_latest_manifest_for_current(
            r#"{"version":"2.6.2","notes":"Bug fixes","pub_date":"2026-11-28T13:00:00Z"}"#,
            "2.6.1",
        )
        .unwrap();
        assert!(newer.available);
        assert!(newer.manual);
        assert_eq!(newer.current_version, "2.6.1");
        assert_eq!(newer.version.as_deref(), Some("2.6.2"));
        assert_eq!(
            newer.release_url.as_deref(),
            Some("https://github.com/FamaSALO/tradejournal/releases/tag/v2.6.2")
        );

        let same = parse_latest_manifest_for_current(r#"{"version":"v2.6.1"}"#, "2.6.1").unwrap();
        assert!(!same.available);
        assert_eq!(same.version, None);
        assert_eq!(
            same.release_url.as_deref(),
            Some("https://github.com/FamaSALO/tradejournal/releases/latest")
        );

        let older = parse_latest_manifest_for_current(r#"{"version":"2.6.0"}"#, "2.6.1").unwrap();
        assert!(!older.available);
        assert!(parse_latest_manifest_for_current(r#"{"version":"not-semver"}"#, "2.6.1").is_err());
        assert_eq!(parse_semver("2.7.0-rc.1"), None);
        assert_eq!(parse_semver("2.7.0-alpha.1"), None);
        assert_eq!(parse_semver("2.7.0+build.5"), None);
        assert!(parse_latest_manifest_for_current(r#"{"version":"2.7.0-rc.1"}"#, "2.6.3").is_err());

        let exact_limit = "a".repeat(MAX_MANIFEST_BYTES);
        assert_eq!(
            read_limited_utf8(exact_limit.as_bytes(), MAX_MANIFEST_BYTES)
                .unwrap()
                .len(),
            MAX_MANIFEST_BYTES
        );
        let over_limit = "a".repeat(MAX_MANIFEST_BYTES + 1);
        assert!(read_limited_utf8(over_limit.as_bytes(), MAX_MANIFEST_BYTES).is_err());
    }

    #[test]
    fn release_url_validation_rejects_untrusted_or_unsafe_urls() {
        assert!(is_allowed_release_url(
            "https://github.com/FamaSALO/tradejournal/releases/latest"
        ));
        assert!(is_allowed_release_url(
            "https://github.com/FamaSALO/tradejournal/releases/tag/v2.6.2"
        ));
        assert!(!is_allowed_release_url("https://evil.example.com/releases"));
        assert!(!is_allowed_release_url(
            "https://github.com/FamaSALO/tradejournal/releases/tag/v2.6.2 & calc"
        ));
        assert!(!is_allowed_release_url(
            "https://github.com/FamaSALO/tradejournal/releases/tag/"
        ));
        assert!(!is_allowed_release_url(
            "http://github.com/FamaSALO/tradejournal/releases/latest"
        ));
        assert!(!is_allowed_release_url(
            "https://github.com/FamaSALO/tradejournal/releases/tag/../../../../evil/repo/releases/latest"
        ));
        assert!(!is_allowed_release_url(
            "https://github.com/FamaSALO/tradejournal/releases/tag/v2.6.3/../../x"
        ));
        assert!(!is_allowed_release_url(
            "https://github.com/FamaSALO/tradejournal/releases/tag/.."
        ));
        assert!(!is_allowed_release_url(
            "https://github.com/FamaSALO/tradejournal/releases/tag/2.6.3"
        ));
        assert!(!is_allowed_release_url(
            "https://github.com/FamaSALO/tradejournal/releases/tag/v2.7.0-rc.1"
        ));
    }

    #[test]
    fn reserved_device_names_and_unsafe_backup_names_are_rejected() {
        for bad_id in [
            "CON", "con", "NUL", "aux", "PRN", "COM1", "com9", "LPT1", "lpt9",
        ] {
            assert!(!valid_screenshot_id(bad_id), "should reject {bad_id}");
            assert!(!valid_screenshot_file_name(&format!("{bad_id}.png")));
        }
        assert!(valid_screenshot_id("CON10"));
        assert!(valid_screenshot_id("shot-1"));

        assert!(valid_backup_name("journal-1700000000000-auto.json"));
        assert!(valid_backup_name("journal-1700000000000-1-manual.json"));
        assert!(valid_backup_name(
            "journal-1700000000000-before-restore.json"
        ));
        assert!(!valid_backup_name("journal-123:ads.json"));
        assert!(!valid_backup_name("journal-123\n-auto.json"));
        assert!(!valid_backup_name("journal-123 auto.json"));
        assert!(!valid_backup_name("journal-.json"));
    }

    #[test]
    fn restore_backup_preserves_target_backup_if_journal_write_fails_at_quota() {
        let store = TempStore::new("restore-quota-fail");
        let oldest_raw = sample_journal("oldest");
        let oldest_name = "journal-1000000000000-manual.json";
        let oldest_path = store.state.paths.backups.join(oldest_name);
        fs::write(&oldest_path, &oldest_raw).unwrap();

        for i in 1..MAX_MANUAL_BACKUPS {
            let path = store
                .state
                .paths
                .backups
                .join(format!("journal-1000000000{:03}-manual.json", i));
            fs::write(&path, sample_journal(&format!("m-{i}"))).unwrap();
        }
        // Replace journal path with a non-empty directory so atomic rename fails.
        fs::create_dir_all(store.state.paths.journal.join("blocker")).unwrap();

        let err = restore_backup(&store.state, oldest_name).unwrap_err();
        assert!(err.contains("Не удалось восстановить копию"));
        assert!(
            oldest_path.exists(),
            "restored backup must not be pruned on failure"
        );
    }

    #[test]
    fn staged_download_enforces_limits_ttl_and_cleans_temp_files() {
        let store = TempStore::new("staged-hardening");
        let b64 = |bytes: &[u8]| base64::engine::general_purpose::STANDARD.encode(bytes);

        // Reject invalid token before decoding invalid base64.
        let err = append_staged_download_chunk(&store.state, "missing-token", "!!!not-base64!!!")
            .unwrap_err();
        assert!(err.contains("Сессия экспорта не найдена"));

        // Enforce 512 MiB cumulative limit and clean up temp file on overflow.
        let overflow_target = store.dir.join("overflow.zip");
        let token = begin_staged_download(&store.state, overflow_target.clone()).unwrap();
        let temp_path = {
            let mut map = lock_or_recover(&store.state.staged_downloads);
            let entry = map.get_mut(&token).unwrap();
            entry.written_bytes = MAX_STAGED_DOWNLOAD_BYTES - 2;
            entry.temp_path.clone()
        };
        assert!(temp_path.exists());
        let overflow_err =
            append_staged_download_chunk(&store.state, &token, &b64(b"1234")).unwrap_err();
        assert!(overflow_err.contains("512 МБ"));
        assert!(!temp_path.exists(), "temp file must be removed on overflow");

        // Enforce MAX_STAGED_DOWNLOADS without leaving orphan temp files when full.
        let mut tokens = Vec::new();
        for i in 0..MAX_STAGED_DOWNLOADS {
            let t =
                begin_staged_download(&store.state, store.dir.join(format!("f-{i}.zip"))).unwrap();
            tokens.push(t);
        }
        let before_tmps = fs::read_dir(&store.dir)
            .unwrap()
            .filter_map(Result::ok)
            .count();
        assert!(begin_staged_download(&store.state, store.dir.join("extra.zip")).is_err());
        let after_tmps = fs::read_dir(&store.dir)
            .unwrap()
            .filter_map(Result::ok)
            .count();
        assert_eq!(
            before_tmps, after_tmps,
            "must not create .tmp when cap is full"
        );

        // Clearing all staged downloads (as on RunEvent::Exit) drops and deletes every .tmp file.
        clear_all_staged_downloads(&store.state);
        let leftover_tmps: Vec<String> = fs::read_dir(&store.dir)
            .unwrap()
            .filter_map(Result::ok)
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with(".tj-") && name.ends_with(".tmp"))
            .collect();
        assert!(
            leftover_tmps.is_empty(),
            "leftover temps: {leftover_tmps:?}"
        );
    }

    #[test]
    fn sanitize_download_filename_strips_nul_and_enforces_extension_allowlist() {
        assert_eq!(
            sanitize_download_filename("backup\0.json"),
            ("backup.json".to_string(), Some("json"))
        );
        assert_eq!(
            sanitize_download_filename("../../evil.exe"),
            ("evil".to_string(), None)
        );
        assert_eq!(
            sanitize_download_filename("export.CSV"),
            ("export.csv".to_string(), Some("csv"))
        );
        assert_eq!(
            sanitize_download_filename("archive.zip"),
            ("archive.zip".to_string(), Some("zip"))
        );
        assert_eq!(
            sanitize_download_filename("report.PDF"),
            ("report.pdf".to_string(), Some("pdf"))
        );
        assert_eq!(
            sanitize_download_filename("CON.json"),
            ("tradejournal-download.json".to_string(), Some("json"))
        );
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
    fn load_journal_handles_missing_valid_and_invalid_files() {
        let store = TempStore::new("load-journal");
        assert_eq!(load_journal(&store.state).unwrap(), None);

        let sample = sample_journal("load");
        save_journal(&store.state, sample.clone()).unwrap();
        assert_eq!(load_journal(&store.state).unwrap(), Some(sample));

        fs::write(&store.state.paths.journal, [0xFF, 0xFE, 0x00]).unwrap();
        let utf8_err = load_journal(&store.state).unwrap_err();
        assert!(utf8_err.contains("Не удалось прочитать файл журнала"));

        let small_path = store.dir.join("small.bin");
        fs::write(&small_path, b"123456789").unwrap();
        assert!(read_regular_file_bytes(&small_path, 8).is_err());
    }

    #[test]
    fn prune_backups_enforces_manual_and_auto_limits_separately() {
        let store = TempStore::new("prune-backups");
        let now = SystemTime::now();
        let payload = sample_journal("prune");

        for i in 0..(MAX_MANUAL_BACKUPS + 3) {
            let reason = if i % 3 == 0 {
                "manual"
            } else if i % 3 == 1 {
                "before-restore"
            } else {
                "removed"
            };
            let path = store
                .state
                .paths
                .backups
                .join(format!("journal-1700000000{i:03}-{reason}.json"));
            fs::write(&path, &payload).unwrap();
            let file = OpenOptions::new().write(true).open(&path).unwrap();
            file.set_modified(now - Duration::from_secs(((MAX_MANUAL_BACKUPS + 5 - i) * 5) as u64))
                .unwrap();
        }

        for i in 0..(MAX_AUTO_BACKUPS + 3) {
            let path = store
                .state
                .paths
                .backups
                .join(format!("journal-1700000001{i:03}-auto.json"));
            fs::write(&path, &payload).unwrap();
            let file = OpenOptions::new().write(true).open(&path).unwrap();
            file.set_modified(now - Duration::from_secs(((MAX_AUTO_BACKUPS + 5 - i) * 5) as u64))
                .unwrap();
        }

        let unrelated = store.state.paths.backups.join("keep-me.json");
        fs::write(&unrelated, "{}").unwrap();

        prune_backups(&store.state.paths.backups);

        let mut manual_kept = Vec::new();
        let mut auto_kept = Vec::new();
        for entry in fs::read_dir(&store.state.paths.backups)
            .unwrap()
            .filter_map(Result::ok)
        {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name == "keep-me.json" {
                continue;
            }
            if is_manual_backup_reason(&backup_reason(&name)) {
                manual_kept.push(name);
            } else {
                auto_kept.push(name);
            }
        }
        assert_eq!(manual_kept.len(), MAX_MANUAL_BACKUPS);
        assert_eq!(auto_kept.len(), MAX_AUTO_BACKUPS);
        assert!(unrelated.exists());
        assert!(!store
            .state
            .paths
            .backups
            .join("journal-1700000000000-manual.json")
            .exists());
        assert!(!store
            .state
            .paths
            .backups
            .join("journal-1700000001000-auto.json")
            .exists());
    }

    #[test]
    fn restore_previous_validates_previous_and_preserves_valid_current() {
        let store = TempStore::new("restore-previous");
        let missing_err = restore_previous(&store.state).unwrap_err();
        assert!(missing_err.contains("Предыдущая версия журнала не найдена"));

        let first = sample_journal("prev-1");
        let second = sample_journal("prev-2");
        save_journal(&store.state, first.clone()).unwrap();
        save_journal(&store.state, second.clone()).unwrap();

        let restored = restore_previous(&store.state).unwrap();
        assert_eq!(restored, first);
        assert_eq!(
            fs::read_to_string(&store.state.paths.journal).unwrap(),
            first
        );
        assert!(list_backups(&store.state)
            .unwrap()
            .iter()
            .any(|backup| backup.reason == "before-restore"));

        fs::write(&store.state.paths.previous, "{not-valid").unwrap();
        let corrupt_prev_err = restore_previous(&store.state).unwrap_err();
        assert!(corrupt_prev_err.contains("JSON"));
        assert_eq!(
            fs::read_to_string(&store.state.paths.journal).unwrap(),
            first
        );

        fs::write(&store.state.paths.previous, &second).unwrap();
        fs::write(&store.state.paths.journal, "{corrupt-current").unwrap();
        let before_count = list_backups(&store.state).unwrap().len();
        let recovered = restore_previous(&store.state).unwrap();
        assert_eq!(recovered, second);
        assert_eq!(list_backups(&store.state).unwrap().len(), before_count);
    }

    #[test]
    fn save_and_load_screenshot_roundtrip_and_reject_invalid_inputs() {
        let store = TempStore::new("screenshots-io");
        let b64 = |bytes: &[u8]| base64::engine::general_purpose::STANDARD.encode(bytes);

        let png_url = format!(
            "data:image/png;base64,{}",
            b64(b"\x89PNG\r\n\x1a\npng-data")
        );
        let saved_png = save_screenshot(&store.state, "shot-png_1", &png_url).unwrap();
        assert_eq!(saved_png.reference, "file:screenshots/shot-png_1.png");
        assert_eq!(
            load_screenshot(&store.state, &saved_png.reference).unwrap(),
            png_url
        );

        let jpg_url = format!(
            "data:image/jpeg;base64,{}",
            b64(b"\xFF\xD8\xFF\xE0jpg-data")
        );
        let saved_jpg = save_screenshot(&store.state, "shot-jpg_2", &jpg_url).unwrap();
        assert_eq!(saved_jpg.reference, "file:screenshots/shot-jpg_2.jpg");
        assert_eq!(
            load_screenshot(&store.state, "shot-jpg_2.jpg").unwrap(),
            jpg_url
        );

        assert!(save_screenshot(&store.state, "../escape", &png_url).is_err());
        assert!(save_screenshot(&store.state, "CON", &png_url).is_err());
        assert!(load_screenshot(&store.state, "file:screenshots/missing.png").is_err());
        assert!(load_screenshot(&store.state, "../escape.png").is_err());
    }

    #[test]
    fn symlink_entries_are_ignored_across_backups_and_screenshots() {
        let store = TempStore::new("symlink-skip");
        save_journal(&store.state, sample_journal("base")).unwrap();

        assert_eq!(
            file_size(&store.state.paths.journal),
            fs::read(&store.state.paths.journal).unwrap().len() as u64
        );
        assert_eq!(file_size(&store.state.paths.screenshots), 0);

        let outside_dir = store.dir.join("outside");
        fs::create_dir_all(&outside_dir).unwrap();
        let outside_backup = outside_dir.join("outside-backup.json");
        let outside_shot = outside_dir.join("outside-shot.png");
        fs::write(&outside_backup, "{not-valid-json").unwrap();
        fs::write(&outside_shot, b"\x89PNG\r\n\x1a\noutside").unwrap();

        let past = SystemTime::now() - Duration::from_millis(UNUSED_SCREENSHOT_GRACE_MS + 60_000);
        let outside_shot_file = OpenOptions::new().write(true).open(&outside_shot).unwrap();
        outside_shot_file.set_modified(past).unwrap();
        drop(outside_shot_file);

        let backup_link = store.state.paths.backups.join("journal-link.json");
        let shot_link = store.state.paths.screenshots.join("link-shot.png");

        if !try_symlink_file(&outside_backup, &backup_link)
            || !try_symlink_file(&outside_shot, &shot_link)
        {
            return;
        }

        let scan = scan_referenced_screenshots(&store.state.paths);
        assert!(
            scan.warnings.is_empty(),
            "symlinked backup/screenshot must be ignored without warnings: {:?}",
            scan.warnings
        );
        assert_eq!(backups_stats(&store.state.paths.backups), (0, 0));
        assert!(list_screenshot_files(&store.state.paths.screenshots)
            .unwrap()
            .is_empty());
        assert_eq!(file_size(&backup_link), 0);
        assert_eq!(file_size(&shot_link), 0);

        let cleanup =
            cleanup_unused_screenshots(&store.state, vec!["link-shot.png".to_string()], &[])
                .unwrap();
        assert_eq!(cleanup.deleted_count, 0);
        assert!(shot_link.symlink_metadata().is_ok());
        assert!(outside_shot.exists());

        let prev_link = store.state.paths.previous.clone();
        if try_symlink_file(&outside_backup, &prev_link) {
            assert_eq!(file_size(&prev_link), 0);
            let prev_scan = scan_referenced_screenshots(&store.state.paths);
            assert!(
                !prev_scan.warnings.is_empty(),
                "symlinked journal.previous.json must emit a warning and block cleanup"
            );
        }
    }
}
