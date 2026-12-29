<div align="center">

<img src="assets/icons/icon-192.png" alt="TradeJournal icon" width="88" height="88">

# TradeJournal

**A local-first, zero-framework trading journal for Windows, macOS, and the Web.**

**English** | [Русский](README.ru.md)

[![Release](https://img.shields.io/github/v/release/FamaSALO/tradejournal?color=31e3aa&label=release&style=flat-square)](https://github.com/FamaSALO/tradejournal/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Web%20PWA-1e293b?style=flat-square)](#download--install)
[![Stack](https://img.shields.io/badge/stack-Tauri%202%20%2B%20Rust%20%2B%20Vanilla%20JS-0f172a?style=flat-square)](#architecture)
[![License: MIT](https://img.shields.io/badge/license-MIT-31e3aa?style=flat-square)](LICENSE)
[![AI-assisted development](https://img.shields.io/badge/AI--assisted-development-6f42c1?style=flat-square)](#ai-assisted-development)

[Live Web Demo](https://famasalo.github.io/tradejournal/) · [Download Latest Release](https://github.com/FamaSALO/tradejournal/releases/latest) · [Screenshots](#screenshots) · [Features](#features) · [Build & Release](#development--build)

<br>

<img src="assets/screenshots/en/overview.png" alt="TradeJournal Overview" width="100%">

</div>

---

## Why TradeJournal?

| Local-First & Private | Zero-Framework Speed | Cross-Platform Parity | Risk-First Analytics |
| :--- | :--- | :--- | :--- |
| All trades, notes, and screenshots stay on your device—no servers, no telemetry, optional `AES-256-GCM` encrypted backups. | Pure HTML5, CSS3, Canvas 2D, and vanilla JS with zero runtime npm dependencies or heavy bundlers. | One codebase powers the **Web / PWA**, **Windows x64** (WebView2), and **macOS universal** (`arm64` + `x86_64`) editions. | Track P&L, `R`-multiples from initial stop, breakeven win rate, open portfolio risk, scale-ins, and partial exits. |

> [!NOTE]
> **What's new in v2.7.0**
> - **Prop-firm accounts with customizable stages & drawdown stop-loss limits** — Choose **Personal** or **Prop account** when creating or editing any account, configure custom evaluation stages (presets for 1/2/3 phases or instant Funded), profit targets, Funded stage selection, and daily / total drawdown stop-loss limits (`Static` or `Trailing`). Advancing to the next stage automatically resets the stage balance while preserving past stage trades.
> - **Non-destructive auto-close on drawdown breach** — Reaching daily or total drawdown closes the account automatically without deleting data, locks new trades/stage transitions, and offers clear actions to download a single-account JSON archive (with screenshots), export CSV, reopen, or delete the account (including replacing a sole closed account).
> - **Safe account balance editing & Upscale prop sync** — Edit starting capital or current balance directly from the sidebar, settings, or prop card via an explicit balance adjustment without altering trade history, P&L, or R. Upscale sync now tags new trades with the active prop stage and reconciles balance via stage `balanceAdjustment`.
> - **UI polish & EN `aria-label` fix** — Fixed the custom select dropdown translating user-entered account names inside `aria-label` in English mode, unified size preset chips (`.fee-chip`), topbar stage selector styling (`.tj-select-period`), form labels, focus rings, and theme-aware amber/green tokens (`243` JS + `35` Rust unit tests).

---

## Screenshots

> Captured on generated demo data in **English** ([Russian gallery](README.ru.md#скриншоты)).

| Overview | Trades |
| :---: | :---: |
| ![Overview](assets/screenshots/en/overview.png) | ![Trades](assets/screenshots/en/trades.png) |
| KPIs, equity curve, daily P&L, and execution discipline | Filters, sorting, thumbnails, open & partially closed trades |

| Analytics & Custom Period Comparison | Period Report & Direct PDF Export |
| :---: | :---: |
| ![Analytics](assets/screenshots/en/analytics.png) | ![Period Report](assets/screenshots/en/report.png) |
| Compare any two custom date ranges (`Period A` vs `Period B`) | Selectable report timeframe with instant multi-page `.pdf` export |

| Trade Editor & Multi-Asset Catalog | Calendar & Day Review |
| :---: | :---: |
| ![Trade Editor](assets/screenshots/en/trade-editor.png) | ![Calendar](assets/screenshots/en/calendar.png) |
| Categorized 330+ crypto/FX/indices/commodities/stocks catalog, scale-ins, partial exits | Daily P&L heatmap, unreviewed-day dots, one-click day review |

| Journal & Psychology | Position Size Calculator |
| :---: | :---: |
| ![Journal](assets/screenshots/en/journal.png) | ![Calculator](assets/screenshots/en/calculator.png) |
| Mood tracking, tags, and consistency streaks | Sizing by current or initial capital with planned R:R |

<div align="center">

| Settings, Themes, Encrypted Backups & Upscale Sync |
| :---: |
| ![Settings](assets/screenshots/en/settings.png) |
| Multiple accounts, risk limits, sessions, themes, backups, and read-only Upscale API sync |

</div>

---

## Features

- **Overview & Date Axis** — net P&L, win rate, breakeven win rate, profit factor, average `R`, open portfolio risk, drawdown, streaks, equity curve, and daily P&L. Switch between **By entry** and **By exit** dates, or pick any preset / custom **From — To** range.
- **Trades, Scale-ins & Partial Exits** — multiple entries (`entries[]`), multiple partial exits (`exits[]`) with volume-allocated fees, **Close remaining** shortcut, contract multiplier, quick risk-% sizing (from current or initial capital), breakeven stop button, fee presets, and pre-trade checklist.
- **Trade Screenshots** — up to 4 labeled screenshots per trade via file picker, clipboard paste (`Ctrl+V`), or drag-and-drop, with row thumbnails and a full-screen lightbox carousel.
- **Analytics & Period Reports** — R distribution, underwater drawdown chart, breakdowns by instrument, setup, weekday, emotion, and trading session; automatic insights; **Compare with previous period** (**Auto** or **Custom dates**); and **Period report** with timeframe picker + direct multi-page `.pdf` export and print layout.
- **Calendar & Journal** — daily P&L heatmap, carried-over exit handling, subtle dot indicator for unreviewed trading days, one-click **Note for this day** prefilled with daily summary, mood tracking, and tag filters.
- **Upscale Prop-Firm Auto-Sync (Desktop)** — read-only integration under **Settings → Upscale integration** using OS credential storage (Windows Credential Manager / macOS Keychain). Automatically imports active and historical trades, partial exits, fees, and reconciles account balance (`accountBalance`) using exact `i128` `fp9` math. API keys never enter `journal.json`, backups, or exports.
- **Prop-Firm Accounts & Safe Balance Editing** — create personal or prop-firm accounts with customizable evaluation stages (presets for 1/2/3 phases or instant Funded), profit targets, Funded stage selection, automatic balance reset when advancing stages while preserving past stage trades, and configurable daily / total drawdown stop-loss limits (Static or Trailing) that automatically close the account without deletion so you can export or delete it. Convert existing accounts between personal and prop anytime, and safely edit starting capital or current balance without altering trade history, P&L, or R.
- **CSV, JSON & Encrypted ZIP Backups** — locale-aware CSV import/export (`;` / `,` / tab, partial exit syntax `qty@price|qty@price`, formula-injection neutralization), full ZIP backups with externalized `screenshots/` (>50 MB round-trip), **per-account export scope** (`summary.md`, `analytics.json`, `trades.csv`, `notes.md`, and per-trade `trades/<date>_<symbol>_<side>_<num>/` folders containing `trade.md`, `trade.json`, and sibling screenshots), **single-trade ZIP export** from the trade modal, and optional local `PBKDF2-SHA256` + `AES-256-GCM` password encryption.
- **Themes, Languages & Shortcuts** — Russian and English UI (user notes, symbols, setups, and account names stay untouched), Dark & Light themes, 8 curated color templates, custom accent/surface colors, and IANA time zones with DST-safe trading sessions.

**Keyboard shortcuts:** `N` — new trade · `/` — search trades · `Esc` — close modal/popover · `Ctrl+V` — paste screenshot · `Ctrl+Enter` / `Ctrl+S` — save trade.

---

## Download & Install

Get the latest binaries from [GitHub Releases](https://github.com/FamaSALO/tradejournal/releases/latest) or open the [Web / PWA version](https://famasalo.github.io/tradejournal/).

### Windows (x64)
- **`TradeJournal_2.7.0_x64-setup.exe`** — per-user NSIS installer (no administrator rights required; installs WebView2 automatically if missing).
- **`TradeJournal_2.7.0_x64-setup.exe.sig`** — updater signature used by built-in auto-updates via `latest.json`.
- **`TradeJournal-portable-2.7.0-x64.zip`** — portable executable (requires WebView2, standard on Windows 10/11).

> [!TIP]
> The Windows installer is not signed with a commercial EV certificate, so SmartScreen may show a prompt on first launch: choose **More info → Run anyway**. Data is stored locally in `%APPDATA%\TradeJournal\`.

### macOS (Universal: Apple Silicon & Intel)
- **`TradeJournal_2.7.0_universal.dmg`** — universal `arm64` + `x86_64` bundle for macOS 10.15 Catalina and newer.

1. Open the DMG and drag `TradeJournal.app` into **Applications**.
2. Because the build is not Apple-notarized, open **System Settings → Privacy & Security → Open Anyway** on first launch (or run `xattr -cr /Applications/TradeJournal.app` in Terminal).
3. Data is stored locally in `~/Library/Application Support/TradeJournal/`. Built-in update checks link directly to the latest GitHub Release DMG.

### Web / PWA (Offline-Capable)
- Open [https://famasalo.github.io/tradejournal/](https://famasalo.github.io/tradejournal/) or serve the repo locally over HTTP(S).
- Installable as a standalone browser app (PWA); a versioned Service Worker caches the app shell for offline use and notifies when a new version is ready.
- Data and screenshots are stored in browser IndexedDB (`tradejournal.journal` and `tradejournal.screenshots`) with automatic migration from older schemas (v1–v3 → v4).

---

## Architecture

```text
index.html + css/ + js/          UI & client logic (HTML5 / CSS3 / Vanilla JS, window.TJ)
            │
            │ window.tradeJournalDesktop (when running in Tauri)
            ▼
js/desktop-bridge.js             Serialized save queue, chunked export streaming, IPC
            ▼
src-tauri/src/lib.rs             Rust commands: atomic JSON storage, backups, PDF/ZIP/CSV/JSON dialogs, updater
src-tauri/src/upscale.rs         Read-only Upscale HTTPS GET proxy, fp9 i128 parser, OS credential store
            ▼
%APPDATA%\TradeJournal\          journal.json, journal.previous.json, screenshots/, backups/
```

<details>
<summary><strong>Project structure</strong></summary>

```text
index.html                  App shell markup and modal dialogs
css/styles.css              Theme variables (dark/light), responsive layout, custom widget & print styles
js/preferences.js           Theme, palette presets, and language preferences
js/i18n-en.js               English translation dictionary (100% RU→EN coverage)
js/i18n.js                  Runtime RU/EN trie-based translation engine
js/desktop-bridge.js        Tauri IPC bridge and serialized storage queue
js/utils.js                 Formatting, IANA timezone/DST math, file download helpers
js/blobstore.js             IndexedDB storage adapter for web journal & screenshots
js/store.js                 Schema v4 data model, v1–v3 migrations, PnL/R/drawdown metrics
js/sample.js                Demo journal generator
js/symbols.js               Deduplicated catalog of 330+ crypto, FX, indices, commodities & stocks
js/csv.js                   Locale-aware CSV parser/exporter with formula-injection protection
js/crypto.js                Zero-dep Web Crypto PBKDF2-SHA256 + AES-256-GCM backup encryption
js/zip.js                   Pure-JS ZIP reader/writer (stored + Deflate) with externalized screenshots
js/upscale.js               Read-only Upscale sync, externalId deduplication & balance reconciliation
js/pdf.js                   Pure-JS multi-page PDF 1.4 generator for Period Reports
js/ui-widgets.js            Theme-styled selects, calendar/time pickers, and tabbed symbol combobox
js/pwa.js                   Service worker registration and update banner (stripped in desktop builds)
js/charts.js                Custom Canvas 2D charts
js/app.js                   Main UI controller, views, modals, period comparison, and event wiring
sw.js                       Versioned Service Worker cache
manifest.webmanifest        PWA manifest
assets/icons/               App icons (192/512, maskable, Apple touch, .ico/.icns)
assets/screenshots/         Localized screenshots (en/ and ru/)
src-tauri/                  Tauri 2 + Rust desktop shell (lib.rs, upscale.rs, main.rs, capabilities)
scripts/                    build-web.mjs (dist/ bundler prep) and check-versions.mjs (10-file sync check)
tests/                      Node test suite (node --test "tests/*.test.mjs")
AGENTS.md                   Architecture & invariant guide for AI coding agents
```

</details>

---

## Development & Build

<details>
<summary><strong>Local checks & tests</strong></summary>

```powershell
npm ci
npm run check:versions
npm run lint
npm test
cargo fmt --manifest-path src-tauri/Cargo.toml --check
npm run web:build
```

</details>

<details>
<summary><strong>Building desktop binaries (Windows & macOS)</strong></summary>

#### Windows (x64)
Requires Rust (`stable`), Node.js 20+, and Microsoft Visual Studio C++ Build Tools:

```powershell
npm ci
npm run build
```

Installer output: `src-tauri\target\release\bundle\nsis\TradeJournal_2.7.0_x64-setup.exe`.

#### macOS (Universal DMG)
Via GitHub Actions (`.github/workflows/macos.yml`):

```bash
gh workflow run macos.yml --ref main
```

Or locally on a Mac:

```bash
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm ci
npm run tauri build -- --target universal-apple-darwin --bundles dmg
```

#### Release workflow
1. Update changelog in `README.md` / `README.ru.md`.
2. Bump version across all 10 files checked by `npm run check:versions`.
3. Tag and push (`git tag v2.7.0 && git push origin v2.7.0`) to trigger `.github/workflows/tauri.yml` (Windows x64 + macOS universal + draft GitHub Release).
4. Always publish GitHub Release notes **in English first, then in Russian**.

</details>

<details>
<summary><strong>Previous releases (2.6.0 – 2.6.7)</strong></summary>

- **v2.6.7** — Full theme-styled controls across selects, date/time pickers (`#tradeTime` and session starts), setup combobox, and analytics controls; live search in long selects; and deduplicated 336+ multi-asset ticker catalog with pinned category tabs.
- **v2.6.6** — Custom period comparison dates, Upscale API account balance reconciliation, Period Report timeframe selector + direct multi-page `.pdf` export, custom select/date widgets, and initial Binance coin catalog.

- **v2.6.5** — Read-only Upscale prop-firm auto-sync with OS credential storage, `AES-256-GCM` password-encrypted JSON/ZIP backups, period-over-period comparison, printable Period report, Calendar unreviewed-day markers & prefilled day review notes, and 18 audit/security/performance fixes.
- **v2.6.3** — Risk `%` calculation from both current and initial capital, live toggle in Trade modal and Risk Calculator, and dropdown UI polish.
- **v2.6.2** — 8 one-click theme templates, custom surface colors, light-theme contrast fixes, and automatic `journal.json` migration.
- **v2.6.1** — Zero-flicker view transitions, instant scroll-to-top, and topbar performance improvements.
- **v2.6.0** — Universal macOS DMG build, custom trading sessions, IANA time zones with DST support, scale-in entries (`entries[]`), fee presets, pre-trade checklists, and multi-screenshot lightboxes.

</details>

<details>
<summary><strong>AI-assisted development</strong></summary>

The code, automated tests, and documentation in this repository are developed with extensive AI assistance and reviewed, verified, and released by the maintainer.

</details>
