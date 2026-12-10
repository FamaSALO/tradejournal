# TradeJournal — Agent Guide (`AGENTS.md`)

> Read this file at the start of every session to understand the TradeJournal architecture, strict invariants, tooling gotchas, and release workflow.

## 1. Project Overview

**TradeJournal** is a **local-first, zero-framework, zero-bundler, minimal-dependency** trading journal available in three editions from a single codebase:
- **Web / PWA** (`index.html`, `css/`, `js/`, `sw.js`, `manifest.webmanifest`) — deployed via GitHub Pages (`https://famasalo.github.io/tradejournal/`).
- **Windows desktop app** — Tauri 2 + Rust (`src-tauri/`), WebView2, NSIS installer + `.sig` auto-updater + portable ZIP.
- **macOS desktop app** — Tauri 2 + Rust (`src-tauri/`), universal Apple Silicon + Intel `.dmg`.

### Core Architectural Principles
- **No UI frameworks, no bundlers, no runtime npm dependencies** (`package.json` only has devDependencies: `eslint`, `@eslint/js`, `globals`, `@tauri-apps/cli`).
- All browser scripts are classic `<script>` IIFEs under `window.TJ` (loaded in dependency order in `index.html`).
- **Schema v4 backward compatibility:** Never break loading or migrating v1–v4 journals, screenshots, backups, or CSV/JSON/ZIP imports/exports.
- **Web vs Desktop parity:** Web stores journal data + screenshots in IndexedDB (with `localStorage` fallback); Desktop stores `journal.json`, `journal.previous.json`, `backups/`, and `screenshots/` on disk under `%APPDATA%\TradeJournal` (Windows) or `~/Library/Application Support/TradeJournal` (macOS) via `js/desktop-bridge.js` → Tauri `invoke`.

---

## 2. Repository Map

- `index.html` — Single-page app markup + modals + `<meta http-equiv="Content-Security-Policy">` (stripped automatically for desktop builds by `scripts/build-web.mjs`).
- `css/styles.css` — Full dark/light theme system via CSS variables (`--bg`, `--panel`, `--panel-2`, `--input-bg`, `--border`, `--border-strong`, `--text`, `--text-strong`, `--text-soft`, `--muted`, `--accent`, `--accent-soft`, `--accent-contrast`, etc.), print rules (`@media print`), and custom widget styles (`.tj-select-*`, `.tj-date-*`, `.tj-combo-*`).
- `sw.js` — Service Worker (`CACHE_NAME` + `APP_SHELL` list of all local assets).
- `js/` modules (order matters in `index.html`):
  - `preferences.js` — Theme, colors, and language (`ru` / `en`) preferences.
  - `i18n-en.js`, `i18n.js` — Bilingual RU→EN dictionary and trie-based translator (`window.TJ.i18n`). User-entered content (`data-i18n-skip`: trade symbols, setups, account names, notes) is never translated.
  - `desktop-bridge.js` — `window.tradeJournalDesktop` wrapper over Tauri `invoke` with serialized storage queue and chunked binary download streaming.
  - `utils.js` — Formatting, IANA timezone/DST math, CSV/JSON/binary download helpers (`U.download`, `U.downloadBytes`).
  - `blobstore.js` — IndexedDB wrapper for web journal & screenshots.
  - `store.js` — Journal state (`schema: 4`), migrations (v1–v4), trade/PnL/R/drawdown metrics, `riskCapital`, caches.
  - `sample.js` — Demo journal generator.
  - `symbols.js` — Curated catalog of 148 Binance USDT pairs + classic FX/indices/stocks + user trade history (`TJ.symbols`).
  - `csv.js` — Locale-aware CSV parser/exporter with formula-injection neutralization and partial exit syntax (`qty@price|qty@price`).
  - `crypto.js` — Zero-dep Web Crypto `PBKDF2-SHA256` + `AES-256-GCM` backup encryption/decryption.
  - `zip.js` — Pure-JS ZIP reader/writer (stored + Deflate via `CompressionStream`/`DecompressionStream`), externalized `screenshots/`, zip-slip & zip-bomb guards.
  - `upscale.js` — Read-only Upscale prop-firm sync (`fp9` math, `externalId` deduplication, `syncAccountBalance` API balance reconciliation).
  - `pdf.js` — Pure-JS multi-page PDF 1.4 generator (`TJ.pdf.buildPdfFromJpegs`, `TJ.pdf.generatePeriodReportPdf`) rendering A4 canvas reports.
  - `ui-widgets.js` — Progressive-enhancement themed select dropdowns, calendar date pickers, and symbol combobox (`TJ.ui`).
  - `pwa.js` — Service Worker registration & update banner (stripped from `dist/` for desktop builds).
  - `charts.js` — Pure Canvas 2D charts.
  - `app.js` — Main UI controller, views, modals, period comparison (`auto` / `custom`), period reports, and event wiring.
- `src-tauri/src/`:
  - `lib.rs` — Window setup, atomic file storage, backups, storage health/GC, download filename sanitization & extension allowlist (`json`, `csv`, `zip`, `pdf`), updater commands.
  - `upscale.rs` — Read-only HTTPS GET proxy to `https://api.upscale.trade` with OS credential storage (Windows Credential Manager / macOS Keychain / 0600 fallback outside `backups/`) and `i128` `fp9` conversion. API keys must NEVER enter `journal.json`, backups, or WebView state.
  - `main.rs` — Desktop binary entry point.
- `scripts/`:
  - `build-web.mjs` — Copies web assets into `dist/` and strips `<meta http-equiv="Content-Security-Policy">`, manifest, and `pwa.js` for Tauri bundling.
  - `check-versions.mjs` — Verifies strict version synchronization across 11 files.
- `tests/` — `node --test "tests/*.test.mjs"` suite (using `tests/helpers/load-tj.mjs` `vm` sandbox and `tests/helpers/fake-dom.mjs`).
- `.github/workflows/`:
  - `web.yml` — Lint, tests, version check, and GitHub Pages deployment.
  - `tauri.yml` — Windows x64 + macOS universal CI checks (`cargo fmt`, `cargo clippy -D warnings`, `cargo test`, `cargo audit`, `npm audit`) and draft GitHub Release creation on `v*` tags.
  - `macos.yml` — Manual macOS universal DMG build workflow.
- `docs/RELEASE-CHECKLIST.md` — Manual release checklist and release rules.

---

## 3. Owner Preferences & Non-Negotiable Rules

1. **Language in chat:** Always respond to the owner in **Russian**, concisely, with clickable `file://` links for referenced files.
2. **GitHub Release notes order:** Always write GitHub Release changelogs **first in English, then in Russian** (documented in `docs/RELEASE-CHECKLIST.md`).
3. **Bilingual UI & docs:**
   - Every new Russian UI string in `index.html` or `js/` must have an English translation in `js/i18n-en.js` (no missing keys, no duplicate keys, no Cyrillic in English values).
   - Keep `README.md` (EN) and `README.ru.md` (RU) synchronized.
4. **Never commit `TASKS.md`** (if present locally as an untracked spec/scratch file) unless explicitly asked.
5. **Git safety:** Never commit, bump versions, merge, push, or publish GitHub Releases without explicit owner instruction/confirmation.

---

## 4. Verification Commands & Test Invariants

Run these before every commit or release:

```powershell
npm.cmd run check:versions
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm.cmd run lint
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm.cmd test
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
cargo fmt --manifest-path src-tauri/Cargo.toml --check
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm.cmd run web:build
```

Key enforced invariants:
- **`check:versions` (11 files must match):** `package.json`, `package-lock.json` (root + `packages[""]`), `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock` (`[[package]] name = "tradejournal"`), `js/app.js` (`APP_VERSION`), `index.html` (`#appVersion`), `sw.js` (`CACHE_NAME`), `README.md`, `README.ru.md`, `docs/RELEASE-CHECKLIST.md`.
- **`tests/sw.test.mjs`:** Every local `<script>` / `<link>` in `index.html` must be listed in `sw.js` `APP_SHELL` with no duplicates.
- **`tests/i18n.test.mjs`:** 100% RU→EN coverage for `index.html` and UI strings.
- **`tests/theme-css.test.mjs`:** Preserves theme CSS variable usage (`.kpi`, `.note-card`, `.chart-tooltip`, light/dark tokens, no flicker-prone `backdrop-filter` on `.topbar`, `@media print`).

---

## 5. Environment & Tooling Gotchas

- **Shell:** Windows PowerShell 5.1 — do **not** use `&&` or `||`; use `; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }` and invoke `npm.cmd` (not `npm`).
- **Rust on local Windows:** `cargo` and `rustfmt` work locally, **but MSVC `link.exe` is not installed on this machine**. Verify `cargo clippy` and `cargo test` on GitHub Actions (`tauri.yml`).
- **Browser testing (`dist/`):** Always serve `dist/` on a **fresh localhost port** with `Cache-Control: no-store` so stale Service Workers from previous sessions cannot serve cached assets; test both desktop (`1280×800`) and mobile (`390×844`) with 0 console/page errors.
- **Rust file exports:** Any new exported file extension (e.g., `json`, `csv`, `zip`, `pdf`) must be explicitly allowlisted in `sanitize_download_filename` and `choose_download_path` in `src-tauri/src/lib.rs`.
- **Cross-realm `vm` tests:** Tests in `tests/` execute browser scripts inside Node `vm` contexts; avoid relying on `instanceof Uint8Array` across realms (`ArrayBuffer.isView(x)` works across realms).

---

## 6. Release Workflow Summary

1. Ensure all changes are tested locally and in a browser (`dist/`), and `README.md` / `README.ru.md` / `docs/RELEASE-CHECKLIST.md` are updated.
2. Bump the version in all 11 files and verify `npm.cmd run check:versions`.
3. Commit on `main` (without `TASKS.md`), tag `vX.Y.Z`, and push both `main` and `vX.Y.Z`.
4. Wait for `.github/workflows/tauri.yml` (`Windows x64`, `macOS universal (release)`, `Publish GitHub Release`) and `web.yml` to finish green.
5. Edit the draft release notes (`gh release edit vX.Y.Z --notes-file ... --draft=false --latest`) with **English first, then Russian**.
