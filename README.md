<div align="center">

<img src="site/assets/og-image.png" alt="Bookmark Manager: one local library for the bookmarks in every browser, shown as index cards stamped Moved and Missing." width="720">

# Bookmark Manager

**One local library for the bookmarks in every browser.**<br>
Free, open source, for Windows. No account, and nothing leaves your computer.

[![CI](https://github.com/Harshitjoc/Bookmark-Manager/actions/workflows/ci.yml/badge.svg)](https://github.com/Harshitjoc/Bookmark-Manager/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/Harshitjoc/Bookmark-Manager?display_name=tag&sort=semver)](https://github.com/Harshitjoc/Bookmark-Manager/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/Harshitjoc/Bookmark-Manager/total)](https://github.com/Harshitjoc/Bookmark-Manager/releases)
[![License: MIT](https://img.shields.io/github/license/Harshitjoc/Bookmark-Manager)](LICENSE)
[![Website](https://github.com/Harshitjoc/Bookmark-Manager/actions/workflows/pages.yml/badge.svg)](https://harshitjoc.github.io/Bookmark-Manager/)

[**Download**](https://github.com/Harshitjoc/Bookmark-Manager/releases/latest) &nbsp;|&nbsp; [Website](https://harshitjoc.github.io/Bookmark-Manager/) &nbsp;|&nbsp; [Install guide](https://harshitjoc.github.io/Bookmark-Manager/install/) &nbsp;|&nbsp; [Privacy](https://harshitjoc.github.io/Bookmark-Manager/privacy/) &nbsp;|&nbsp; [Report a problem](https://github.com/Harshitjoc/Bookmark-Manager/issues/new/choose)

</div>

---

Years of bookmarks end up scattered across browsers and profiles, duplicated, and quietly rotting. Bookmark Manager finds
the bookmarks in Chrome, Edge, Firefox and more on your Windows PC, puts them in one searchable library, and tells you which
links have stopped working.

## Features

- **Finds your bookmarks for you.** Detects installed browsers and every profile, including Chrome's account-synced bookmarks, and imports them with their original folders. Rescan any time; bookmarks you deleted in the browser are marked, not silently dropped.
- **One searchable library.** Search titles, addresses, notes and tags. Tags, notes, favorites, your own nested folders, sorting, grouping, and bulk actions.
- **Duplicate detection you control.** Exact copies, near-identical addresses (http or https, `www`, trailing slash, tracking parameters), and different addresses that redirect to the same page. Nothing is merged unless you choose to, and a merge can be undone.
- **Careful link checking.** Nine plain-language states with a reason for each. A single failure never marks a link broken; a page must be missing on two checks at least 12 hours apart. Per-site pacing, retries, history, and nothing is ever deleted because of a check. Private and local addresses are skipped.
- **Private by design.** No account, no server, no analytics. The app window cannot reach the internet. It contacts the internet only to check the links you bookmarked and to look for updates, and both can be turned off.
- **Safe with your data.** Crash-safe saving with checksums, automatic backups, restore, and removed bookmarks that can be brought back.
- **Import and export.** Export as an HTML file any browser can import, or JSON. Import an HTML or JSON bookmarks file from any browser.
- **Smart collections (local).** One-click auto-organize suggests collections like Development, News, Podcasts, Video, Learning, and Shopping from the page domain/title/path ? runs locally, no data leaves your computer.
- **Cross-device sync (no server).** Sync through a folder you already use (OneDrive/Dropbox/Google Drive/Syncthing/USB). Each device writes a snapshot and merges others non-destructively, with device identity and optional passphrase-encrypted snapshots.
- **Runs quietly (optional).** Scheduled rescans, backups, and syncs, from the system tray.
- **Browser extension (beta).** A dashboard to search, filter, sort, and open your browser bookmarks (favorites, recent/visited, categories, pagination) plus save the current page to the desktop app with tags, notes, and favorite. Near-instant browser-change sync. See [docs/EXTENSION.md](docs/EXTENSION.md).

## Download and install

Bookmark Manager is for **64-bit Windows 10 and 11** (developed and tested on Windows 11).

**[Download installer (v0.3.2, x64)](https://github.com/Harshitjoc/Bookmark-Manager/releases/download/v0.3.2/BookmarkManager-Setup-0.3.2-x64.exe)** &nbsp;?&nbsp; **[Portable zip (v0.3.2)](https://github.com/Harshitjoc/Bookmark-Manager/releases/download/v0.3.2/BookmarkManager-0.3.2-win-x64-portable.zip)** &nbsp;?&nbsp; [All releases](https://github.com/Harshitjoc/Bookmark-Manager/releases) &nbsp;?&nbsp; [Checksums](https://github.com/Harshitjoc/Bookmark-Manager/releases/download/v0.3.2/SHA256SUMS.txt)

| Platform | Format | File | Notes |
| --- | --- | --- | --- |
| Windows 64-bit | Installer (.exe) | `BookmarkManager-Setup-<version>-x64.exe` | Recommended. Installs for your user account, no administrator rights, updates itself. |
| Windows 64-bit | Portable (.zip) | `BookmarkManager-<version>-win-x64-portable.zip` | Unzip anywhere and run `Bookmark Manager.exe`. Does not update itself. |
| All | Checksums | `SHA256SUMS.txt` | To verify a download. |
| macOS, Linux, Windows on ARM | | | Not built. The app is Windows-only today. |

Replace `<version>` with the release number. Pre-releases (a version with a hyphen, such as `0.3.2-beta.1`) are marked as pre-releases on the releases page; use the stable release unless you want to help test.

**The installer is not code-signed yet**, so Windows SmartScreen may show "Windows protected your PC". Verify the checksum, then choose **More info**, then **Run anyway**:

```powershell
Get-FileHash .\BookmarkManager-Setup-<version>-x64.exe -Algorithm SHA256
```

The value must match the line for that file in `SHA256SUMS.txt`. More detail: the [install guide](https://harshitjoc.github.io/Bookmark-Manager/install/).

### System requirements

- Windows 10 or Windows 11, 64-bit
- Nothing else to install (no Node.js, no database)
- Internet access only if you turn on link checks or update checks

## Quick start

1. Run the installer. The app opens when it finishes.
2. On the **Overview**, choose **Scan browsers**. You will see each browser and profile it read and how many bookmarks it found.
3. Browse and search in **All bookmarks**. Review overlaps in **Duplicates**.
4. Open **Link health** and choose **Check all links** to see which links still work.

### Examples

- *Find that article from years ago:* type a word from its title, address or your own notes into the search box.
- *Clean up after years of saving:* open **Duplicates**, check the suggested one to keep, and choose **Merge into the selected one**. Tags and notes from the others are combined into it.
- *Find dead links:* **Link health** > **Check all links**, then open **Broken** and **Domain unavailable**.
- *Move to another browser:* **Settings** > **Export as HTML**, then import the file in that browser.
- *A site blocks the checker:* open the link in your browser, and if it works choose **I checked it, it works** in the details panel.
- *Sort a messy collection:* on **Overview**, choose **Auto-organize** to sort unfiled bookmarks into smart collections (Tech, News, Podcasts, etc.) locally.
- *Use bookmarks on two PCs:* set the same sync folder (OneDrive/Dropbox/USB) on each device and choose **Sync devices**. No account, no server.

### Configuration

Everything is in **Settings and backups**:

| Setting | Default |
| --- | --- |
| Look for new bookmarks in my browsers | Every 6 hours (only after your first scan) |
| Make a backup | Every day, plus before risky changes |
| Recheck links | Every week |
| Check links in the background | Off |
| Keep running in the system tray / start with Windows | Off |
| Check for app updates | On |
| Private addresses to allow for link checks | None |
| Sync across devices (local folder) | Off (choose a sync folder) |

Settings also shows where your data is stored (a folder inside your Windows user profile), and lets you restore a backup.
Uninstalling keeps that folder.

## Build from source

You need [Node.js](https://nodejs.org/) 22 or newer and Git.

```
git clone https://github.com/Harshitjoc/Bookmark-Manager.git
cd Bookmark-Manager
npm install
npm start
```

| Command | What it does |
| --- | --- |
| `npm test` | Run the test suite |
| `npm run lint` | Check every JavaScript file parses |
| `npm run selfcheck` | Boot the real app in a temporary folder and verify it |
| `npm run dist` | Build the installer and portable zip into `dist/` |
| `npm run site:build` / `npm run site:validate` | Build and check the website |

## How releases are made

Everything is automated with GitHub Actions, in `.github/workflows`:

| Workflow | When | What it does |
| --- | --- | --- |
| `ci.yml` | Every pull request and push to the main branch | Lint, tests on Windows and Linux, website build and validation, and an installer build |
| `release.yml` | A pushed tag like `v1.2.3` | Verifies the tag, runs the tests, builds the installer and portable zip, publishes a GitHub release with checksums and generated notes |
| `pages.yml` | Changes to `site/`, and every release | Builds and publishes the website, with the download section filled in from the real releases |

A failed build never publishes anything, and releases are never overwritten. See [docs/RELEASING.md](docs/RELEASING.md) for how to release and how to fix a failed run.

## Contributing

Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems privately, as described in [SECURITY.md](SECURITY.md).

## Support

- Questions and bugs: [open an issue](https://github.com/Harshitjoc/Bookmark-Manager/issues/new/choose)
- Setup help: the [install guide](https://harshitjoc.github.io/Bookmark-Manager/install/)

## FAQ

<details><summary>Does it upload my bookmarks anywhere?</summary>

No. Your library is a folder on your computer. The app contacts the internet only to check the links you bookmarked (directly, and automatic checks are off until you turn them on) and to look for updates (which you can turn off). See the [privacy page](https://harshitjoc.github.io/Bookmark-Manager/privacy/).

</details>

<details><summary>Will it change my browser's bookmarks?</summary>

No. It only reads the browsers' bookmark files (a copy, in Firefox's case). Removing a bookmark here never removes it from the browser.

</details>

<details><summary>Which browsers work?</summary>

Chrome, Edge, Firefox and Opera are tested on real installations. Brave, Vivaldi, Opera GX and Chrome Beta use Chrome's format and are looked for too, but are not yet tested on real installations. Any other browser works through an exported HTML file.

</details>

<details><summary>Is there a Mac or Linux version?</summary>

Not yet. It is built with Electron, so it may be possible later, but nothing has been built or tested for other systems.

</details>

<details><summary>Does the browser extension install itself?</summary>

Almost. One click in the app connects it to your browsers, but browsers do not let any program install an extension silently, so you add it once with Developer mode. Details in [docs/EXTENSION.md](docs/EXTENSION.md).

</details>

## License

[MIT](LICENSE). Copyright (c) 2026 Bookmark Manager contributors.

