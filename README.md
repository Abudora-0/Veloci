<div align="center">
  <picture>
    <source srcset="docs/logo-dark.svg" media="(prefers-color-scheme: dark)" />
    <img src="docs/logo.svg" alt="Veloci" width="300" />
  </picture>

  **A download manager for Windows: videos, large files and whole pages.**

  [Website](https://velocii.vercel.app) | [Download](https://github.com/Abudora-0/Veloci/releases/latest)

  ![Platform](https://img.shields.io/badge/platform-Windows-0078D6?style=flat-square&logo=windows11&logoColor=white)
  ![License](https://img.shields.io/badge/license-MIT-green?style=flat-square)
  ![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square&logo=tauri&logoColor=white)
  ![Rust](https://img.shields.io/badge/Rust-orange?style=flat-square&logo=rust&logoColor=white)
  ![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)
  ![Python](https://img.shields.io/badge/Python-3.11%2B-3776AB?style=flat-square&logo=python&logoColor=white)
</div>

---

## Overview

Veloci is a Tauri desktop app with a Python download engine built on [yt-dlp](https://github.com/yt-dlp/yt-dlp). Paste one link to get that video or file, or paste a listing page (or a page range) to queue everything on it.

A few listing page templates have a tuned extractor; any other site gets a generic, best-effort scan.

<div align="center">
  <picture>
    <source srcset="docs/screenshot-light.png" media="(prefers-color-scheme: light)" />
    <img src="docs/screenshot.png" alt="The Veloci window with a table of downloads" width="885" />
  </picture>
</div>

## Features

- **Download table**: every row shows a small picture, size, progress, speed and time left. Sort, search, or filter by video, audio, archives, programs and documents.
- **Single video or file**: paste a link, check the title and size, pick a quality and folder, then download now or later.
- **Listing pages**: scan one page or a range (`1-20`) and download the lot.
- **Multi-connection downloads**: large files are split across up to 32 connections and resume after a pause or restart. The details panel shows which parts have arrived. Streams (HLS, DASH) download several fragments at once.
- **Scheduler**: start waiting downloads at a set time on the days you choose, and pause them again later. Veloci can start with Windows for this.
- **Proxy**: use an HTTP or SOCKS5 proxy just to open a blocked site and download the files directly, or route everything through it.
- **Quality**: takes the closest version the site offers, so a 480p request does not download the original first. Converting with ffmpeg is an opt-in for sites that only offer one large file. "Sound only" keeps just the audio.
- **History**: finished downloads are remembered, so a new scan does not queue them again. "Remove from list" keeps that history; "Forget" clears it.
- **Readable errors**: failures say what went wrong, and passing network errors are retried automatically.
- **Light and dark themes**, following Windows or fixed.
- **Browser extension**: takes over browser downloads, spots videos on pages and grabs files from whole sites.
- **Stays current**: the video site support (yt-dlp) updates itself once a day, verified against the published checksum.

### Browser extension

1. Open Veloci once. It registers itself with Chrome and Edge for your Windows user.
2. Open `chrome://extensions` or `edge://extensions` and turn on **Developer mode**.
3. In Veloci, go to **Settings > Browser extension** and press **Open the extension folder**.
4. Back in the browser, choose **Load unpacked** and select that folder. After updating Veloci, press **Reload** there.

What it does:

- **Takes over downloads** of the file types you choose. A small window asks whether to download now, later, or in the browser; you can turn it off, or skip it for some file types. Hold **Alt** while clicking to keep one in the browser. If the app cannot be reached, the browser downloads the file as usual.
- **Video button** on players with a quality menu, plus a list of the video and audio a page has loaded in the toolbar popup.
- **Right-click** a link, video or page to send it, or collect every link on a page.
- **Site grabber**: scans a page and, if you like, the pages it links to (up to two levels), then lets you filter and pick files.
- **Settings**: file types, minimum size, sites to leave alone, quality, whether downloads start at once, and whether cookies are shared.

DRM protected video cannot be downloaded.

The extension talks to Veloci through [native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging): the browser starts `veloci.exe` only for this extension, so web pages cannot send downloads. So that sign-in downloads work, it can pass the cookies for the download's own address to the app. They stay on your PC, are never saved in the queue, YouTube and Google cookies are never sent, and you can switch this off.

The registration is `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.veloci.app` (and the same under `Microsoft\Edge`), pointing to a small file in `%LOCALAPPDATA%\com.veloci.app`. The copy of Veloci you started last receives the links, and a development build can only receive them while `npm run tauri dev` is running. Delete those keys to undo it.

### Using a proxy

Veloci does not provide a proxy or VPN. Enter the address of one you have under Settings, for example `socks5://127.0.0.1:40000` or `http://host:port`, and choose:

- **To open sites, then download directly**: pages and video information go through the proxy, files do not. If a direct download fails, Veloci tries it once more through the proxy.
- **For everything**: all traffic goes through the proxy.

This affects Veloci only, not the rest of the system.

## Tech stack

| Layer | Stack |
|---|---|
| Desktop shell | [Tauri 2](https://tauri.app/) (Rust) |
| Frontend | TypeScript + Vite, no framework |
| Download engine | Python, [yt-dlp](https://github.com/yt-dlp/yt-dlp), [httpx](https://www.python-httpx.org/), [selectolax](https://github.com/rushter/selectolax) |
| IPC | Newline-delimited JSON over stdio between the Rust shell and the Python engine |
| Persistence | SQLite (download queue, status, and metadata history) |

## Getting started

### Prerequisites

- [Rust](https://www.rust-lang.org/tools/install) + the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your platform
- [Node.js](https://nodejs.org/) 18+
- [uv](https://docs.astral.sh/uv/) (Python package/venv manager) with Python 3.11+
- [ffmpeg](https://ffmpeg.org/) on `PATH` (needed to merge separate video and audio, and to convert)

### Setup (development)

```bash
# Python engine
cd engine
uv sync

# Desktop app (installs JS deps, then runs the Tauri dev build)
cd ../app
npm install
npm run tauri dev
```

`npm run tauri dev` talks to the engine straight out of `engine/.venv`, so it only works on a machine with that environment set up. Use a release build to share the app.

### Building a release

A release bundles the engine as a folder built with [PyInstaller](https://pyinstaller.org/), with [Deno](https://deno.com/) beside it (yt-dlp needs it for YouTube), so the installed app needs neither Python nor `uv`. ffmpeg is not bundled and still has to be on `PATH`.

```bash
# 1. Freeze the engine into app/src-tauri/engine-dist
cd engine
uv sync
uv run python build.py

# 2. Build the installer
cd ../app
npm install
npm run tauri build
```

The installers (`.msi` and `-setup.exe`) are under `app/src-tauri/target/release/bundle/`.

## Project layout

```
Veloci/
├── app/            Tauri shell: Rust backend (src-tauri/) + TypeScript frontend (src/)
├── engine/         Python download engine (yt-dlp, segmented downloads, SQLite queue, site extractors)
├── extension/      Chrome and Edge extension: download takeover, video button, site grabber
└── landing/        Website
```

## License

Released under the [MIT License](LICENSE).
