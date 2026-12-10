# TradeJournal — trading journal

English | [Русский](README.ru.md)

[![AI-assisted development](https://img.shields.io/badge/AI--assisted-development-6f42c1)](#ai-assisted-development)

> **AI-assisted development.** The code, tests, and documentation are created with extensive AI assistance and reviewed by the maintainer. [Details](#ai-assisted-development).

A local-first trading journal in three editions:

- **Windows app** — a lightweight installer built with Tauri 2 and Rust, with the same interface and file-based data storage.
- **macOS app** — a universal Apple Silicon and Intel build in DMG format with the same interface and file-based data storage.
- **Web version** — a static page with no server that can be opened in a browser or published on GitHub Pages.

> The app interface is available in Russian and English; Russian is the default. This README is available in both languages.

[Download the latest version](https://github.com/FamaSALO/tradejournal/releases/latest)

![TradeJournal overview](assets/preview.png)

## Technology and architecture

The app uses no UI frameworks or interface bundler: the same interface is written in HTML5, CSS3, and vanilla JavaScript. The `index.html`, `css/`, and `js/` files work as a regular web page and are loaded inside the Windows app.

- **Windows shell** — Tauri 2 and Rust. The window, file storage, backups, and system dialogs live in `src-tauri/src/lib.rs`.
- **WebView2** — the app uses Microsoft Edge WebView2, the system component, instead of a bundled browser. This keeps the installer and installation folder small.
- **UI-to-system bridge** — Tauri `invoke` through `js/desktop-bridge.js`. The UI has no access to Node.js and can only call commands registered in Rust.
- **Security** — Content Security Policy, Tauri permissions in `src-tauri/capabilities/default.json`, no remote content loading, and atomic file writes.
- **Charts** — custom Canvas 2D rendering without third-party libraries.
- **Storage** — JSON files in `%APPDATA%\TradeJournal` (Windows) or `~/Library/Application Support/TradeJournal` (macOS): atomic writes, `journal.previous.json`, automatic and manual backups, and a separate `screenshots/` folder for images. In the web version, both the journal (`tradejournal.journal`) and screenshots (`tradejournal.screenshots`) are stored in IndexedDB with automatic migration from `localStorage` and fallback when IndexedDB is unavailable. Data schema v4; v1, v2, and v3 journals are migrated automatically without losing trades, notes, or screenshots.
- **Build** — Tauri CLI 2.12, stable Rust, an NSIS installer for Windows x64 (`windows-latest`), and a universal macOS DMG (`macos-15`).
- **Publishing** — GitHub Pages for the web version; GitHub Releases for Windows builds and universal macOS DMG builds with combined `SHA256SUMS.txt`.

```text
index.html + css/ + js/          interface
            │
            │ window.tradeJournalDesktop
            ▼
js/desktop-bridge.js             Tauri invoke + save queue
            ▼
src-tauri/src/lib.rs             Rust: window, files, backups, dialogs
            ▼
%APPDATA%\TradeJournal\          journal.json, screenshots/, backups/
```

## Features

- **Overview** — net P&L, win rate, breakeven win rate, profit factor, average R, open portfolio risk, drawdown, trade streaks, equity curve, and daily P&L. Partially closed positions are counted by their realized portion.
- **Date axis and custom range** — switch Overview and Analytics between **By entry** and **By exit** dates, plus a custom **From — To** date range for accurate analysis of swing trades closed in a period.
- **Trades** — add, edit, and delete trades; filters, search, and sorting; scale-in entries (`entries[]`), quick risk-% sizing (from current or initial capital), breakeven stop button, fee presets, pre-trade checklist; up to 4 labeled screenshots per trade with clipboard paste (`Ctrl+V`), drag-and-drop, and a full-screen lightbox carousel; automatic P&L, R, and RR calculation. R is calculated from the initial stop; the current stop is stored separately. In the web version, both the journal and screenshots are stored in IndexedDB.
- **Contract multiplier** — for futures and options: P&L and risk are multiplied by the number of units of the asset in the contract. The multiplier defaults to 1.
- **Partial exits and open positions** — multiple exits with their own quantity, price, and date; a **Close remaining** button; **Open** and **Partially closed** statuses; remaining position size and realized P&L. Commission is allocated by volume: a partially closed position carries only the share of the commission for the closed volume, and the remainder is charged on the next exit. After the update, P&L of saved partially closed trades may be recalculated downward.
- **Thumbnails and pagination** — the screenshot is visible directly in the trade row, and the journal is split into pages while preserving filters and sorting.
- **CSV import** — preview before adding, Russian and English headers, `;`, `,`, and tab separators, quotes, BOM, numbers and dates in various formats, partial exits in the `quantity@price|quantity@price` format, duplicate skipping, and import cancellation.
- **ZIP import** — the **Import JSON / ZIP** button accepts both JSON and a TradeJournal ZIP export: the app extracts `journal.json` from the archive itself and shows the same preview. Compressed Deflate entries are unpacked with the built-in `DecompressionStream`; files are read from memory and are not written to disk under names from the archive.
- **Calendar** — a profit heatmap by day with detailed statistics for the selected day, a subtle indicator on trading days without a journal note, and one-click **Note for this day** prefilled with the day's trade/P&L summary.
- **Analytics** — R distribution, underwater drawdown chart, breakdown by instrument, setup, day of week, emotion, and trading session; setup, monthly, and tag tables; period-over-period comparison (**Compare with previous period**); automatic insights; and a local printable **Period report** (HTML/PDF via browser print dialog).
- **Time zone and trading sessions** — trade time is stored in UTC and displayed in the journal in the selected IANA time zone. Session boundaries and names are configurable in **Settings → Risk management**; sessions are calculated in the same time zone.
- **Journal** — notes with mood, tags, and consistency statistics.
- **Calculator** — position size, risk per trade, stop loss, and take profit.
- **Settings** — trader profile with an avatar, multiple named accounts with their own trades, notes, and risk settings; starting balance, risk, daily limits, currency, time zone, trading session boundaries, CSV/JSON export, a ZIP archive with screenshots, CSV/JSON import, demo data, and cleanup.
- **ZIP backups** — the archive contains `journal.json`, a `screenshots/` folder with extracted images (so large backups >50 MB round-trip cleanly; legacy ZIPs with inline screenshots remain fully supported), and a `README.txt` with restore instructions. One file moves the entire journal to another device.
- **PWA and offline** — the web version can be installed as an app from the browser; a service worker caches the interface, and an update banner with an **Update** button appears when a new version is available.
- **Desktop updates** — Windows checks for signed updates in GitHub Releases, downloads the installer, and restarts; macOS checks GitHub Releases on launch or manually and notifies when a new version is available with a direct link to the release page to download the DMG.
- **Interface language and themes** — Russian and English interfaces, dark and light themes, eight ready-made templates, accent presets or a custom accent, and custom background and panel colors in **Settings → Interface**. Changes are saved on the device; notes, journal entries, account names, symbols, and setups are never translated.
- **Drafts** — the trade form automatically saves unsaved changes, restores them when reopened, and warns when closing. Drafts are tied to an account and a trade.
- **Discipline and emotions** — an execution quality score and analysis of how psychology affects results.
- **Responsive layout** — a separate layout for phones in the web version.

Keyboard shortcuts: `N` — new trade, `/` — search, `Esc` — close a window, `Ctrl+V` — paste a screenshot into an open trade editor, `Ctrl+Enter` or `Ctrl+S` — save the trade.

## Interface language and appearance

Open **Settings → Interface**:

- **Language** — Russian or English. The interface reloads after switching; Russian is the default. Only interface labels are translated. User content — notes, journal entries, account names, symbols, and setups — is shown exactly as entered.
- **Theme** — dark or light. The theme applies to the whole app, including charts and the calendar.
- **Ready-made templates** — eight curated sets in one click: Mint, Graphite, Midnight, Ocean, Sunset, Morning, Cream, and Steel. A template sets the theme, accent, background, and panel colors together. After applying one, any color can still be adjusted manually; the template highlight disappears as soon as the colors stop matching.
- **Interface colors** — a preset accent or any custom accent color, plus custom background and panel colors. Profit and loss colors stay green and red regardless of the accent.
- **Reset appearance** — returns the theme and colors to their defaults without changing the selected language.

Preferences are stored locally in the browser or desktop app and do not affect the journal, screenshots, or backups.

## Screenshots

The screenshots use generated demo data; no real journal is shown.

| Overview | Trades |
| --- | --- |
| ![Overview](assets/screenshots/overview.png) | ![Trades](assets/screenshots/trades.png) |
| Key metrics, equity curve, and daily P&L | Filters, partial exits, and open positions |

| Calendar | Analytics |
| --- | --- |
| ![Calendar](assets/screenshots/calendar.png) | ![Analytics](assets/screenshots/analytics.png) |
| Daily P&L heatmap and the selected day's trades | R distribution and performance breakdowns |

| Journal | Calculator |
| --- | --- |
| ![Journal](assets/screenshots/journal.png) | ![Calculator](assets/screenshots/calculator.png) |
| Notes with mood, tags, and consistency statistics | Position size, risk, stop loss, and take profit |

| Settings | Trade editor |
| --- | --- |
| ![Settings](assets/screenshots/settings.png) | ![Trade editor](assets/screenshots/trade-editor.png) |
| Accounts, risk management, data, and updates | Partial exits, R/RR, screenshots, and notes |

## What's new in 2.6.6

- **Custom period comparison dates** — in **Analytics → Compare with previous period**, switch between **Auto** and **Custom dates** to compare any two date ranges (`Period A` vs `Period B`) directly against each other.
- **Upscale API balance sync** — connecting, checking, switching, or syncing an Upscale prop account automatically reconciles the TradeJournal account balance with the live API account balance (`accountBalance`).
- **Period report PDF download & period selector** — **Period report** now lets you choose the report period (All time, 30 days, 90 days, This month, This year, or Custom range) right inside the modal and download a ready multi-page `.pdf` file directly alongside printing.
- **Theme-styled selects, date pickers & Binance coin list** — replaced native browser popups for the **All time** period dropdown, all date fields across the app, and the trade **Symbol** selector with theme-aware popovers, and expanded the symbol catalog with 140+ popular Binance USDT pairs.

## What's new in 2.6.5

- **Upscale prop-firm auto-sync (Desktop)** — connect a read-only Upscale API key in **Settings → Upscale integration** to automatically record open trades, partial/full exits, and fees with `externalId` deduplication and exact `i128` `fp9` math; the API key is stored exclusively in the OS credential store (Windows Credential Manager / macOS Keychain) and never enters the journal, backups, or exports.
- **Password-encrypted backups (AES-256-GCM)** — optionally encrypt JSON and ZIP backups locally with a password using Web Crypto (`PBKDF2-SHA256` + `AES-256-GCM`), with automatic password prompt and decryption on import.
- **Analytics & review upgrades** — compare the selected period against the previous period (KPI deltas + setup table), generate a local printable **Period review** report (HTML/PDF with inline SVG equity curve), and start a prefilled **Day review note** straight from the Calendar with an indicator for unreviewed trading days.
- **Major reliability, math, and security audit fixes** — multi-tab conflict protection, IndexedDB recovery & split-brain protection, draft screenshot GC protection, >50 MB ZIP round-trip with externalized `screenshots/`, CSV thousands/CP1251/formula-injection fixes, DST & partial-exit math fixes, 10k-trade performance optimization, mobile `390px` polish, hardened Tauri capabilities/IPC/updater, and CI dependency updates.

## What's new in 2.6.3

- **Risk % from both current and initial capital** — choose between **Current capital** and **Initial capital** directly in **Settings → Risk management**, switch bases on the fly right in the Trade modal (`Current` / `Initial`), see both percentages simultaneously in the trade calculation strip, and toggle between current and initial capital in the Risk Calculator; Overview's **Open risk** KPI also follows the selected base.
- **UI polish** — styled the new risk-base toggle controls cleanly in the app theme and hid Chromium's duplicate native triangle icon on dropdowns so only a single subtle right-aligned chevron appears.

## What's new in 2.6.2

- **macOS update notifications** — the macOS app now checks GitHub for newer releases on launch and manually; clicking **Install** opens the latest GitHub Release page so you can download the new DMG right away.
- **Quick position sizing by risk %** — in the trade form, quick buttons (`0.5%`, `1%`, `2%`, plus your configured default risk %) calculate position size in one click from **current account capital** (`start balance + realized P&L`) and initial stop distance.
- **Live capital risk %** — the trade modal now displays the current capital and live trade risk in currency and `%` of current capital, and the Risk Calculator keeps balance synced with current capital automatically.

## What's new in 2.6.1

- **Theme switching from presets** — switching between **Dark** and **Light** themes in **Settings → Appearance** now resets previous preset background/panel/accent overrides cleanly, fixing the issue where dark presets (Graphite, Midnight, Ocean, Sunset) stayed dark after selecting Light theme.

## What's new in 2.6.0

- **IndexedDB journal storage & multi-screenshots** — the web version now stores the journal in IndexedDB with automatic `localStorage` migration, and trades support up to 4 labeled screenshots with a carousel lightbox.
- **Scale-in entries, breakeven stop & fee presets** — partial entry legs (`entries[]`) calculate weighted entry price and position history; the trade form adds a "Stop to breakeven" button and saved commission templates.
- **Exit-date analytics, Underwater Drawdown & risk metrics** — adds an entry/exit date-mode toggle, custom date range, Canvas 2D drawdown chart, monthly/tag performance tables, open portfolio risk, and breakeven win rate.
- **Pre-trade checklist, Journal search & Deflate ZIP** — configurable checklist rules before trade entry, text/mood/tag search in Journal, Deflate-compressed ZIP archives, and chunked desktop export streaming.
- **Storage, calculation & security hardening** — safer desktop backup recovery, stricter ZIP/CSV/DOM validation, DST-safe calendar dates, and desktop export reliability fixes.

## What's new in 2.5.2

- **Day panel P&L** — the selected day's result and per-trade P&L are shown again. Trades opened and closed on the same day, including partial exits, are no longer skipped.

## What's new in 2.5.1

- **No flicker when switching sections** — the entrance animation is gone: it flashed the whole screen on every switch and could leave content transparent until the first frame.
- **No shimmer while scrolling** — the sticky header and the mobile menu backdrop no longer blur the page: in WebView2 that forced a full-page repaint on every scroll. Section changes now jump to the top instantly.
- **macOS build** — a universal DMG for Apple Silicon and Intel. Data is stored in `~/Library/Application Support/TradeJournal`, and updates are installed manually for now.

## What's new in 2.5.0

- **Session column and sorting** — the trades table now has a `Session` column: sort trades by trading session, and the order follows the session start time.
- **Session editor** — in settings you can add and remove trading sessions instead of only adjusting the four defaults. Custom session names are never translated.
- **All IANA time zones** — the time zone field is now a grouped list: popular trading zones first, then every IANA zone, each with its current UTC offset.
- **Live current session** — settings show the current session and time in the selected time zone, updating every 30 seconds and immediately when the time zone or session boundaries change.

## Windows app

### Installation

The GitHub Release contains:

- `TradeJournal_2.6.6_x64-setup.exe` — an NSIS installer for the current user, without administrator rights.
- `TradeJournal_2.6.6_x64-setup.exe.sig` — the installer signature for auto-update.
- `TradeJournal-portable-2.6.6-x64.zip` — a portable version that runs without installation.
- `latest.json` — the update manifest read by the Windows app.
- `SHA256SUMS.txt` — file checksums.

The installer is not signed with a certificate. On first launch, Windows SmartScreen may show a warning: choose **More info → Run anyway**. This is expected for a build without a paid code-signing certificate.

If WebView2 is missing from the system, the installer downloads and installs it. The portable version requires WebView2 to be already installed — it is usually present with Microsoft Edge on Windows 10 and 11.

On first launch, the app shows a demo journal. Data from the web version or the old Electron version can be migrated through **Settings → Export JSON** and then **Settings → Import JSON / ZIP**. The import button accepts both JSON and a ZIP export: `journal.json` is extracted from the archive automatically. Before replacing the journal, the app shows a dry-run report: how many current trades will be replaced and how many trades from the file will be skipped, with reasons — for example, "no symbol: 2, invalid date: 1". Trades without a symbol or with an invalid date are not imported, so they cannot silently take today's date; other accounts, trades, notes, and screenshots are imported with warnings about losses. If `%APPDATA%\TradeJournal\journal.json` already exists, the app automatically migrates the old format to the new one: previous settings, trades, and notes go into the **Main account**, and embedded screenshots are moved to the `screenshots` folder.

### Upscale prop-firm sync (Desktop)

The Windows and macOS desktop apps include an optional read-only **Upscale** integration (**Settings → Upscale integration**):

- Connects over HTTPS strictly to `https://api.upscale.trade` from the Rust backend using `GET`-only requests (accounts, markets, active positions, portfolio history, and position events) with exact `i128` parsing of Upscale `fp9` (`10^9`-scaled) numeric strings.
- Automatically creates open trades and appends partial/full exits and fees while deduplicating by Upscale position ID (`externalId`) and preserving manual notes, tags, setup, emotion, discipline, and screenshots.
- **API key security:** the `usk_...` key is stored exclusively in the OS credential store (Windows Credential Manager with DPAPI file fallback; macOS Keychain with `0600` file fallback outside `backups/`), is never written to `journal.json`, backups, or exports, is never returned back to the WebView (only a masked label such as `usk_••••1a2b`), and is deleted immediately on **Disconnect** or account deletion.

### Auto-update

The Windows app checks for updates at startup and can update without manually downloading the installer:

- The update source is GitHub Releases of the `FamaSALO/tradejournal` repository, with the `latest.json` manifest at `https://github.com/FamaSALO/tradejournal/releases/latest/download/latest.json`.
- The app compares versions and only offers a newer build. A manual check is available in **Settings → App and local files → Check for updates**. If an update is found, a **Download and install** button appears next to it — it downloads and installs the new version immediately, just like the button in the top banner.
- The installer is downloaded in the background, verified against the embedded public key, and launched with an app restart. A corrupted or foreign signature is rejected.
- If there is no network or GitHub is unavailable, the app keeps working and shows an error only during a manual check.
- The portable version does not use auto-update: unpack the new ZIP over the old folder while keeping `%APPDATA%\TradeJournal`.
- The private signing key is stored only in GitHub Actions Secrets (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`) and never enters the repository.

### Size and resource usage

Measurements on Windows 11 x64 with a 77-trade journal, right after launch:

| Metric | Electron 1.0.0 | Tauri 2.0.0 |
| --- | ---: | ---: |
| Installer | 112.8 MB | 1.2 MB |
| Installed folder | 357.7 MB | 3.2 MB |
| Process working set | ≈ 497 MB | ≈ 417 MB |
| Process private memory | ≈ 352 MB | ≈ 270 MB |

The installed Tauri folder contains only `tradejournal.exe` and the uninstaller. The WebView2 browser engine is already part of Windows and is not duplicated in the app; Electron bundled its own copy of Chromium. The WebView2 service cache takes about 70 MB in `%LOCALAPPDATA%\com.famasalo.tradejournal` and is created on first launch.

RAM usage depends on the WebView2 version, the open section, and the amount of data, so the figures above are a guide, not a hard guarantee.

### Where data is stored

The desktop app stores all journal data, screenshots, and backups in a separate user folder (WebView `localStorage` is used only for local UI appearance/language preferences, unsaved trade-form drafts, and backup reminder metadata):

```text
%APPDATA%\TradeJournal\
├── journal.json            main journal file (profile, accounts, trades, notes)
├── journal.previous.json   previous version of the file
├── screenshots\            trade screenshot files
└── backups\                backups
```

- The path and the **Open data folder**, **Create backup**, and **Restore** buttons are in **Settings → App and local files**.
- An automatic backup is created on save, but no more than once every 10 minutes. A manual backup can be created at any time.
- The last 20 automatic and manual backups are kept. Before a restore, the current state is also saved as a separate backup.
- Screenshots are stored as separate files in `screenshots/`, and `journal.json` keeps only references. Images retain detail: in the Windows app, up to 2560 px without quality loss (PNG) or in high-quality WebP; in the web version, up to 1920 px in WebP. When a screenshot is deleted or replaced, the old file is not removed automatically, so restored backups continue to work.
- **Settings → App and local files → Storage health** shows how much space the journal, screenshots, previous version, and backups use. **Scan** also finds files not referenced by `journal.json`, `journal.previous.json`, or any backup. Only such unused files can be deleted; the list and size are shown before deletion, and references are checked again immediately before cleanup.
- Uninstalling the app does not delete the journal, screenshots, or backups. The data remains in `%APPDATA%\TradeJournal`.
- The entire `TradeJournal` folder can be copied to another computer to move the journal with screenshots and backup history.
- The WebView2 service cache is stored separately in `%LOCALAPPDATA%\com.famasalo.tradejournal` and does not contain journal data.
- Starting with 2.2.0, `journal.json` uses schema v3: a trade has `multiplier` and an `exits` array. When an old file is opened, the previous single `exit` becomes the only partial exit, and a fully closed trade keeps the weighted exit price. A regular backup is created before migration.
- Starting with 2.3.0, schema v4 is used: trade time is stored in UTC in `timeUtc`, while `date` and `time` remain the local representation in the account's time zone. Account settings contain `timezone` and a `sessions` array with session names and start times. When a v3 schema is opened, the previous local date and time are converted to UTC in the system time zone; when the time zone changes, date and time are recalculated from `timeUtc`.

### Build

Requirements:

- Node.js 22.12+ and npm;
- stable Rust with the MSVC toolchain (`rustup default stable-x86_64-pc-windows-msvc`);
- Visual Studio Build Tools with the **Desktop development with C++** component and the Windows SDK;
- Microsoft Edge WebView2 Runtime to run the app.

On Windows, use `npm.cmd` if PowerShell blocks `npm.ps1`.

```powershell
npm.cmd install
npm.cmd run dev
```

Build the installer:

```powershell
npm.cmd run build
```

The finished installer and executable appear here:

```text
src-tauri\target\release\TradeJournal.exe
src-tauri\target\release\bundle\nsis\TradeJournal_2.6.6_x64-setup.exe
```

The portable build is produced by packing `TradeJournal.exe` into a ZIP. This is what the CI build in `.github/workflows/tauri.yml` does.

Checks before building:

```powershell
npm.cmd run lint              # ESLint static checks
npm.cmd test                  # node:test for storage, CSV, ZIP, i18n, and PWA
npm.cmd run check:versions    # version must match in all files
cargo fmt --check --manifest-path src-tauri/Cargo.toml
npm.cmd run web:build         # prepare desktop dist/ for Tauri and cargo test
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
```

`npm.cmd run web:build` copies the desktop interface assets into `dist/` and strips the web-only CSP meta tag and PWA service worker registration. CI also runs these checks (plus `npm audit` and `cargo audit`), builds the Windows installer with updater signature and the macOS universal DMG, and generates `latest.json` and `SHA256SUMS.txt`.

If MSVC Build Tools are not installed locally, use the ready CI build: push changes to the `main` branch, wait for the **Build Tauri app** workflow to finish, and download the artifact.

### Release

A release is published automatically from a tag:

```powershell
git tag v2.6.6
git push origin v2.6.6
```

The tag must match the version in `package.json`: version `2.6.6` requires tag `v2.6.6`. If they differ, the workflow fails. A tag build runs the **Build Tauri app** workflow, builds the installer and all artifacts, and then creates a draft GitHub Release with the installer, `.sig` signature, portable ZIP, `latest.json`, and `SHA256SUMS.txt`. A regular push to `main` builds artifacts but does not create a draft. If a draft or published release already exists for the tag, the workflow does not overwrite it and fails.

Until the draft is published with **Publish**, the links in `latest.json` are not visible to users and auto-update to 2.6.6 is unaffected. After checking the files on Windows, publish the draft on the release page (always write release notes in English first, followed by Russian); users will receive the notification and can download and install the update. To roll back after publication, delete the release or publish a fixed version.

Before publishing, follow the [manual release checklist](docs/RELEASE-CHECKLIST.md) (in Russian).

## macOS app

Version 2.6.6 is built as a universal app for Apple Silicon (arm64) and Intel (x86_64). The minimum system version is macOS 10.15 Catalina.

### Installation

The `TradeJournal-macos-<sha>` CI artifact contains:

- `TradeJournal_2.6.6_universal.dmg` — the app image;
- `SHA256SUMS.txt` — the DMG checksum.

1. Open the DMG and drag `TradeJournal.app` into the **Applications** folder.
2. Launch the app. The build is not signed with an Apple certificate and is not notarized, so Gatekeeper may show "Apple cannot check it for malicious software".
3. Open **System Settings → Privacy & Security**, scroll down, and click **Open Anyway** next to TradeJournal, then confirm the launch.

If the button is missing or the app still does not start, remove the quarantine flag in Terminal:

```bash
xattr -cr /Applications/TradeJournal.app
open /Applications/TradeJournal.app
```

### Where data is stored

The macOS app uses the same file storage as the Windows version:

```text
~/Library/Application Support/TradeJournal/
├── journal.json            main journal file
├── journal.previous.json   previous version of the file
├── screenshots/            trade screenshot files
└── backups/                backups
```

The path and the **Open data folder**, **Create backup**, and **Restore** buttons are available in **Settings → App and local files**. Uninstalling the app does not delete the journal, screenshots, or backups. The entire `TradeJournal` folder can be copied to move the journal to another Mac.

### Updates

On macOS, TradeJournal checks GitHub Releases automatically on launch (and on demand in **Settings → App and local files**) and shows an update banner when a newer version is published. Clicking install opens the GitHub Release page so you can download the new `TradeJournal_2.6.6_universal.dmg`, replace the app in **Applications**, and confirm launch in **Privacy & Security** if needed. The journal and settings are preserved.

### Building the universal DMG

The build runs in the **Build macOS app** GitHub Actions workflow (`.github/workflows/macos.yml`) on `macos-15`:

```bash
gh workflow run macos.yml --ref main
```

When it finishes, download the `TradeJournal-macos-<sha>` artifact — it contains `TradeJournal_2.6.6_universal.dmg` and `SHA256SUMS.txt`.

Locally on a Mac:

```bash
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm install
npm run tauri build -- --target universal-apple-darwin --bundles dmg
```

The finished DMG appears in `src-tauri/target/universal-apple-darwin/release/bundle/dmg/`.

## Web version

1. Download the project folder.
2. Open `index.html` in a browser.

The web version remains static: it needs no server, Node.js, or installed app. Demo data loads on first launch. You can remove it with the **Start from scratch** button on the home page.

### Install as an app and offline mode

- On GitHub Pages, the web version registers a service worker and caches the interface, styles, scripts, manifest, and icons. After the first visit, the journal works offline.
- The browser may offer to install TradeJournal as a separate app (Chrome/Edge: install icon in the address bar; Android: "Add to Home screen"; iOS Safari: "Add to Home Screen").
- The cache is versioned: when a new version is released, the service worker downloads the update in the background, and an **Update available** banner with an **Update** button appears in the UI.
- The service worker and PWA manifest work only when opened over HTTP(S) (GitHub Pages or a local server). Opening `index.html` directly via `file://` works as a regular page, but without offline caching and installation.
- Data is still stored only in the browser (journal and screenshots in IndexedDB, with `localStorage` fallback) and is not synchronized between devices.

## Data storage in the web version

The journal is stored in the browser's IndexedDB (`tradejournal.journal`, with automatic migration from `localStorage` under `tradejournal.v1` and fallback when IndexedDB is unavailable); the stored value contains the current v4 schema with the profile, accounts, contract multiplier, scale-in entries, partial exits, UTC trade times, time zone, fee presets, pre-trade checklist, and configurable trading sessions. Web-version screenshots are stored separately in IndexedDB (`tradejournal.screenshots`) under `idb:screenshots/<id>` references. Old v1, v2, and v3 schemas are read and migrated automatically on first open: local date and time of old trades are converted to UTC in the selected time zone, and embedded screenshots are moved to IndexedDB. Nothing is sent to a server.

- Unsaved trade-form drafts are stored separately under `tradejournal.draft.v1.<accountId>.<tradeId|new>`.
- Data is tied to the browser and page address: `file://` and GitHub Pages use different storage.
- Clearing site data deletes the journal and screenshots.
- The browser requests persistent storage for IndexedDB to reduce the risk of automatic eviction. The actual size and quota are shown in **Settings → Storage usage**, which displays the `navigator.storage.estimate()` estimate.
- For a backup, use **Settings → Export JSON** or **Export ZIP**. Screenshots from IndexedDB are embedded in the export (or stored under `screenshots/` inside ZIP), so the file can be moved to another device; on import they are moved back to IndexedDB. You can optionally enable **Encrypt JSON / ZIP with a password (AES-256-GCM)** to encrypt the backup locally using the built-in Web Crypto API (`PBKDF2-SHA256` + `AES-256-GCM`); encrypted backups are detected and decrypted automatically during **Import JSON / ZIP**.
- After exporting JSON or ZIP, the app remembers the export date in `tradejournal.meta`. If no backup has been made for more than 7 days, a reminder is shown once per session at startup; it can be postponed. The last export date is visible in settings.
- If saved data is corrupted, the app does not overwrite it; it offers to download the original file and only then reset the journal.
- Deleting trades and notes, importing, loading demo data, and clearing can be undone immediately after the action via a button in the notification. This is short-term insurance, not a replacement for a backup.

## Project structure

```text
index.html                  App markup and modal windows
css/styles.css              Styles and responsive layout
js/preferences.js           Theme, palette presets, and language preferences
js/i18n-en.js               English translation dictionary
js/i18n.js                  Runtime RU/EN translation engine
js/utils.js                 Formatting, reference data, date handling
js/blobstore.js             IndexedDB journal & screenshots storage adapter
js/store.js                 Storage, v4 data model, and metric calculations
js/csv.js                   CSV parsing, delimiter detection, and import preview
js/crypto.js                Local Web Crypto (PBKDF2 + AES-256-GCM) backup encryption
js/zip.js                   ZIP archive creation without external libraries
js/upscale.js               Read-only Upscale position sync and deduplication
js/pwa.js                   Service worker registration and update banner
js/desktop-bridge.js        Bridge between the UI and Tauri
js/sample.js                Demo data generator
js/charts.js                Canvas charts
js/app.js                   UI logic and routing
eslint.config.mjs           ESLint configuration
manifest.webmanifest        Installable web app manifest
sw.js                       Service worker with versioned cache
assets/icons/               PWA 192/512, maskable, and apple-touch-icon icons
assets/og-image.png         Open Graph and Twitter cover
src-tauri/src/lib.rs        Rust commands, file storage, backups, and updates
src-tauri/src/upscale.rs    Read-only Upscale HTTPS client, fp9 parser, and OS secret store
src-tauri/src/main.rs       Desktop app entry point
src-tauri/tauri.conf.json   Window, CSP, NSIS, WebView2, and auto-update
src-tauri/tauri.macos.conf.json  macOS build: DMG, icon.icns, minimum version
src-tauri/Cargo.toml        Rust dependencies and release optimization
src-tauri/capabilities/     Tauri permissions
scripts/build-web.mjs       Prepare dist/ for Tauri
scripts/check-versions.mjs  Check version consistency across files
tests/                      node:test for storage, CSV, ZIP, PWA, and metadata
.github/workflows/web.yml   CI: linter, tests, and web build
.github/workflows/tauri.yml CI: checks, tests, build, and latest.json
.github/workflows/macos.yml CI: universal macOS DMG build
build/icon.ico              App icon
assets/preview.png          README preview
```

## Publishing the web version to GitHub Pages

1. Upload the files to a GitHub repository.
2. Open **Settings → Pages**.
3. Under **Build and deployment**, select **Deploy from a branch**, the `main` branch, and the `/ (root)` folder.
4. Save the settings — the site will be available at `https://<username>.github.io/<repository>/`.

Desktop build files for Windows and macOS are not published to GitHub Pages and are not committed to the repository.

## AI-assisted development

TradeJournal is developed with extensive AI assistance. AI coding assistants help with implementation, tests, documentation, and release automation. Every change is reviewed, tested on Windows, and published by the maintainer, who remains responsible for the project. AI is a development tool here, not an author or maintainer.

## License

The project is distributed under the MIT License. The full text is in [LICENSE](LICENSE). Copyright (c) 2026 FamaSALO.
