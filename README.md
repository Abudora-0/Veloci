<div align="center">
  <picture>
    <source srcset="docs/logo-dark.svg" media="(prefers-color-scheme: dark)" />
    <img src="docs/logo.svg" alt="Veloci" width="300" />
  </picture>

  # Veloci

  A download manager for Windows: videos, large files and whole pages.

  [Website](https://velocii.vercel.app) | [Download for Windows](https://velocii.vercel.app/download) | [Docs](https://velocii.vercel.app/docs)

  ![Platform](https://img.shields.io/badge/platform-Windows-0078D6?style=flat-square&logo=windows11&logoColor=white)
  ![License](https://img.shields.io/badge/license-MIT-green?style=flat-square)
  ![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square&logo=tauri&logoColor=white)
  ![Rust](https://img.shields.io/badge/Rust-orange?style=flat-square&logo=rust&logoColor=white)
  ![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)
  ![Python](https://img.shields.io/badge/Python-3.11%2B-3776AB?style=flat-square&logo=python&logoColor=white)
</div>

<p align="center">
  <b>English</b> |
  <a href="docs/i18n/README.ur.md">اردو</a> |
  <a href="docs/i18n/README.hi.md">हिन्दी</a> |
  <a href="docs/i18n/README.es.md">Español</a> |
  <a href="docs/i18n/README.zh-CN.md">简体中文</a> |
  <a href="docs/i18n/README.ar.md">العربية</a> |
  <a href="docs/i18n/README.fr.md">Français</a> |
  <a href="docs/i18n/README.pt-BR.md">Português</a>
</p>

Veloci is a Tauri desktop app with a Python download engine built on [yt-dlp](https://github.com/yt-dlp/yt-dlp). Paste one link to get that video or file, or paste a listing page (or a page range) to queue everything on it.

A few listing page templates have a tuned extractor; any other site gets a generic, best-effort scan.

<div align="center">
  <picture>
    <source srcset="docs/screenshot-light.png" media="(prefers-color-scheme: light)" />
    <img src="docs/screenshot.png" alt="The Veloci window with a table of downloads" width="885" />
  </picture>
</div>

## Features

- The download table shows a small picture, size, progress, speed and time left for each file. Sort it, search it, or filter by video, audio, archives, programs and documents.
- Paste a link to a video or file, check the title and size, pick a quality and folder, then download now or later.
- Scan a listing page, or a range such as `1-20`, and download everything on it.
- Large files are split across up to 32 connections and resume after a pause or restart. The details panel shows which parts have arrived. Streams (HLS, DASH) download several fragments at once.
- The scheduler starts waiting downloads at a set time on the days you choose and pauses them again later. Veloci can start with Windows for this.
- Videos and photos from Instagram, TikTok, X, Pinterest and other social sites. A post with several pictures goes into its own folder.
- When a site looks blocked, Veloci goes through a proxy by itself, or you can route chosen traffic through one.
- When the queue finishes it can shut down, sleep, hibernate or close. Each download can also open a "Download complete" window.
- Stays in the tray when closed, can watch the clipboard for links, sorts files into folders by type and takes numbered batches such as `photo[001-020].jpg`.
- Veloci takes the closest quality the site offers, so a 480p request does not download the original first. Converting with ffmpeg is an opt-in for sites that only offer one large file. "Sound only" keeps just the audio.
- Finished downloads are remembered, so a new scan does not queue them again. "Remove from list" keeps that history; "Forget" clears it.
- Failures say what went wrong, and passing network errors are retried automatically.
- Light and dark themes, following Windows or fixed.
- Move waiting downloads up or down the queue, set one speed limit for all of them, and give a download a new link when the old one expires, keeping what is already on disk.
- Saved site logins, with the password encrypted by Windows and sent only to that site.
- A short setup guide on first start.
- A browser extension takes over browser downloads, puts a Download button on videos, adds "Download with Veloci" to the right-click menu and grabs files from whole sites.
- The video site support (yt-dlp) updates itself once a day, verified against the published checksum.

### Browser extension

In Veloci, go to **Settings > Browser extension** (or follow the setup guide) and press **Set up** next to your browser. Veloci opens the browser and copies the address of its extensions page:

1. Paste the address and press Enter.
2. Turn on **Developer mode**.
3. Drag Veloci's extension folder onto the page, or choose **Load unpacked** and select it.

Veloci shows when the extension has connected. Later updates of the app reload the extension by themselves. Browsers do not let another program add an extension from disk, so these three steps cannot be skipped.

What it does:

- It takes over downloads of the file types you choose. A small window asks whether to download now, later, or in the browser; you can turn it off, or skip it for some file types. Hold **Alt** while clicking to keep one in the browser. If the app cannot be reached, the browser downloads the file as usual.
- Videos get a **Download this video** button with a quality menu. On a feed it picks the post the video belongs to. The toolbar popup lists the video and audio a page has loaded.
- Right-click a video, picture, link or page and choose **Download with Veloci**, or select text to collect the links in it.
- The site grabber scans a page and, if you like, the pages it links to (up to two levels), then lets you filter and pick files.
- You can set file types, minimum size, sites to leave alone, quality, whether downloads start at once, and whether cookies are shared.

DRM protected video cannot be downloaded.

The extension talks to Veloci through [native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging): the browser starts `veloci.exe` only for this extension, so web pages cannot send downloads. So that sign-in downloads work, it can pass the cookies for the download's own address to the app. They stay on your PC, are never saved in the queue, YouTube and Google cookies are never sent, and you can switch this off.

The registration is `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.veloci.app` (and the same under `Microsoft\Edge`), pointing to a small file in `%LOCALAPPDATA%\com.veloci.app`. The copy of Veloci you started last receives the links, and a development build can only receive them while `npm run tauri dev` is running. Delete those keys to undo it.

### Using a proxy

Veloci does not provide a proxy or VPN. By default it connects directly and, only when a site looks blocked, tries again through the address under **Settings > Proxy**. With no address there, it uses Cloudflare WARP, Tor, v2rayN, Clash or NekoRay if one of them is running on the PC.

[Cloudflare WARP](https://one.one.one.one) is free. To run it as a local proxy that only Veloci uses, install it and then, in PowerShell:

```powershell
warp-cli registration new
warp-cli mode proxy
warp-cli connect
```

Settings also has "To open sites, then download directly", "For everything" and "Never". This affects Veloci only, not the rest of the system.

## How it works

<p align="center">
  <img src="docs/how-it-works.svg" alt="A link goes to the engine, which finds the video, downloads it in parallel parts that survive a pause, and joins video and sound into one file.">
</p>

Veloci is two programs. The window is a Tauri app, and the downloading is done by a Python engine that it starts and talks to in lines of JSON.

1. You paste a link, or the browser extension sends one. The engine asks yt-dlp what is there. For a listing page it scans the page for items.
2. The chosen files go into a queue in a SQLite database, so they are still there after a restart.
3. If the server allows it, a large file is split into parts that download at the same time. Each part keeps its own progress, which is how a paused download continues where it stopped.
4. When video and sound arrive separately, ffmpeg joins them.
5. The browser extension reaches Veloci through the browser's native messaging, so web pages cannot send downloads themselves.

## Install

[Download the installer](https://velocii.vercel.app/download) (64 MB) or the [MSI package](https://velocii.vercel.app/download/msi) (83 MB). It is not code signed, so SmartScreen may warn you the first time: choose More info, then Run anyway. Veloci needs 64-bit Windows. Sites that send picture and sound separately also need [ffmpeg](https://ffmpeg.org/) on your `PATH`.

## Tech stack

| Layer | Stack |
|---|---|
| Desktop shell | [Tauri 2](https://tauri.app/) (Rust) |
| Frontend | TypeScript + Vite, no framework |
| Download engine | Python, [yt-dlp](https://github.com/yt-dlp/yt-dlp), [httpx](https://www.python-httpx.org/), [selectolax](https://github.com/rushter/selectolax) |
| IPC | Newline-delimited JSON over stdio between the Rust shell and the Python engine |
| Persistence | SQLite (download queue, status, and metadata history) |

## Build from source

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

## Contributing

Bug reports, ideas and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to send one, and the [code of conduct](CODE_OF_CONDUCT.md) applies to everyone taking part. Please report security problems the way [SECURITY.md](SECURITY.md) describes.

## License

Released under the [MIT License](LICENSE).

The installer also carries these programs under their own licenses: [yt-dlp](https://github.com/yt-dlp/yt-dlp) (Unlicense), [Deno](https://github.com/denoland/deno) (MIT) and [gallery-dl](https://github.com/mikf/gallery-dl) (GPL-2.0, run as a separate program, its license is in the engine folder).
