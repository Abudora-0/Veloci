"""Turn any url into a list of downloadable formats, and pick one.

Three sources, cheapest first: the url is a file itself; the page links to
per-quality files (page_meta.py); otherwise yt-dlp extracts it.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import mimetypes
import re
import tempfile
import time
from dataclasses import dataclass, field, replace
from pathlib import Path, PurePosixPath
from typing import Callable
from urllib.parse import unquote, urlparse

import httpx

from veloci_engine.core import gallery, net, segmented
from veloci_engine.core.hints import NONE as NO_HINTS
from veloci_engine.core.hints import Hints
from veloci_engine.core.interpreter import subprocess_env, yt_dlp_command
from veloci_engine.core.page_meta import fetch_page_meta
from veloci_engine.core.process import NO_WINDOW_KWARGS, kill_process_tree

VIDEO = "video"
FILE = "file"
GALLERY = "gallery"  # several photos or clips from one post

_EXTRACT_TIMEOUT_SECONDS = 90.0
# In-page ad banners and muted previews that the generic extractor picks up.
_JUNK_URL = re.compile(r"(banner|\.gif\.mp4)", re.IGNORECASE)
_MIN_DURATION = 20
_PLAYLIST_TYPES = ("mpegurl", "dash+xml")
_BLOCKED = re.compile(r"403|cloudflare|challenge|impersonat", re.IGNORECASE)
_NOTHING_FOUND = re.compile(r"unsupported url|no downloadable video|no video formats|unable to extract", re.IGNORECASE)

# Pages yt-dlp knows well: fetching them first only costs time.
_KNOWN_SITES = {
    "youtube.com", "youtu.be", "instagram.com", "tiktok.com", "vm.tiktok.com", "twitter.com", "x.com",
    "reddit.com", "old.reddit.com", "v.redd.it", "facebook.com", "fb.watch", "vimeo.com",
    "dailymotion.com", "twitch.tv", "soundcloud.com", "pinterest.com", "pin.it",
}
_YOUTUBE = {"youtube.com", "youtu.be", "music.youtube.com"}
# This client needs no JavaScript challenge, which makes the lookup about three
# times faster. The full lookup follows if it comes back short.
_QUICK_YOUTUBE = "youtube:player_client=visionos;skip=hls;player_skip=configs"

_LOOKUP_KEPT_SECONDS = 600.0
# url -> (when, proxy, hints, lookup), for the download that follows the Add window
_lookups: dict[str, tuple[float, str | None, Hints, asyncio.Task]] = {}


class ResolveError(Exception):
    pass


@dataclass
class Format:
    url: str
    ext: str = "mp4"
    height: int | None = None
    filesize: int | None = None
    format_id: str | None = None
    direct: bool = True  # a single plain HTTP file, so it can be segmented
    has_video: bool = True
    has_audio: bool = True
    bitrate: float = 0.0
    headers: dict = field(default_factory=dict)


@dataclass
class Media:
    url: str
    kind: str = VIDEO
    title: str | None = None
    duration: float | None = None
    thumbnail: str | None = None
    formats: list[Format] = field(default_factory=list)
    info: dict | None = None  # yt-dlp's own record, when it did the extracting
    source: str | None = None  # what yt-dlp extracted, when it wasn't url itself

    def qualities(self) -> list[dict]:
        sizes: dict[int, int | None] = {}
        for fmt in self.formats:
            if fmt.has_video and fmt.height:
                sizes[fmt.height] = max(sizes.get(fmt.height) or 0, fmt.filesize or 0) or None
        return [{"height": h, "filesize": sizes[h]} for h in sorted(sizes, reverse=True)]


@dataclass
class Choice:
    video: Format
    audio: Format | None = None

    @property
    def filesize(self) -> int | None:
        sizes = [f.filesize for f in (self.video, self.audio) if f and f.filesize]
        return int(sum(sizes)) if sizes else None

    @property
    def direct(self) -> bool:
        return self.video.direct and self.audio is None


AUDIO = "audio"


def target_height(quality: str) -> int | None:
    digits = quality.removesuffix("p")
    return int(digits) if digits.isdigit() else None


def choose(media: Media, quality: str) -> Choice:
    """The closest quality the source really offers: the best at or below the
    requested height, else the smallest above it."""
    videos = [f for f in media.formats if f.has_video] or media.formats
    if not videos:
        raise ResolveError("no downloadable video found on this page")
    if quality == AUDIO and media.kind == VIDEO:
        tracks = [f for f in media.formats if f.has_audio and not f.has_video]
        if tracks:
            return Choice(max(tracks, key=lambda f: (f.ext == "m4a", f.bitrate)))
        quality = "worst"  # the sound is taken out of the smallest video

    heights = sorted({f.height for f in videos if f.height})
    if heights:
        wanted = target_height(quality)
        if quality == "worst":
            height = heights[0]
        elif wanted is None:
            height = heights[-1]
        else:
            height = max((h for h in heights if h <= wanted), default=heights[0])
        pool = [f for f in videos if f.height == height]
        video = max(pool, key=lambda f: (f.has_audio, f.direct, f.bitrate, f.filesize or 0))
    else:
        # yt-dlp lists formats from worst to best.
        video = videos[0] if quality == "worst" else videos[-1]

    audio = None
    if not video.has_audio:
        tracks = [f for f in media.formats if f.has_audio and not f.has_video]
        if tracks:
            audio = max(tracks, key=lambda f: (f.ext == "m4a", f.bitrate))
    return Choice(video, audio)


def _filename_from_headers(url: str, headers: httpx.Headers) -> str:
    disposition = headers.get("content-disposition", "")
    match = re.search(r"filename\*=(?:UTF-8'')?([^;]+)", disposition, re.IGNORECASE)
    if match is None:
        match = re.search(r'filename="?([^";]+)', disposition, re.IGNORECASE)
    name = unquote(match.group(1).strip()) if match else unquote(PurePosixPath(urlparse(url).path).name)
    return name or "download"


def _site(url: str) -> str:
    host = urlparse(url).hostname or ""
    return host.removeprefix("www.").removeprefix("m.")


def _sniff_file(url: str, proxy: str | None, hints: Hints) -> Media | None:
    """A Media for a plain file url, or None if it's a page or a playlist."""
    try:
        with net.client(proxy, timeout=15.0, cookies=hints.jar(), auth=hints.auth()) as client:
            size, _, headers = segmented.inspect(client, url, hints.headers())
    except (httpx.HTTPError, httpx.InvalidURL):
        return None  # let yt-dlp try; some sites reject range requests on pages
    content_type = headers.get("content-type", "").lower()
    if "html" in content_type or any(kind in content_type for kind in _PLAYLIST_TYPES):
        return None
    if urlparse(url).path.lower().endswith((".m3u8", ".mpd", ".html", ".php")):
        return None
    name = hints.filename or _filename_from_headers(url, headers)
    if not PurePosixPath(name).suffix:
        name += mimetypes.guess_extension(content_type.split(";")[0].strip()) or ""
    ext = PurePosixPath(name).suffix.lstrip(".") or "bin"
    return Media(
        url=url,
        kind=FILE,
        title=name,
        formats=[Format(url=url, ext=ext, filesize=size, headers=hints.headers())],
    )


def _from_page_links(url: str, proxy: str | None, hints: Hints) -> Media | None:
    meta = fetch_page_meta(url, proxy=proxy, hints=hints)
    if not meta.quality_links:
        return None
    referer = {**hints.headers(), "Referer": url}
    return Media(
        url=url,
        title=meta.title,
        thumbnail=meta.thumbnail,
        formats=[
            Format(url=link, height=height, headers=referer)
            for height, link in sorted(meta.quality_links.items())
        ],
    )


def _formats(info: dict) -> list[Format]:
    result = []
    for raw in info.get("formats") or [info]:
        vcodec, acodec = raw.get("vcodec"), raw.get("acodec")
        if not raw.get("url") or (vcodec == "none" and acodec == "none"):
            continue
        headers = dict(raw.get("http_headers") or info.get("http_headers") or {})
        if raw.get("cookies"):
            headers["Cookie"] = "; ".join(
                part.strip()
                for part in raw["cookies"].split(";")
                if part.strip().split("=")[0].lower() not in ("domain", "path", "expires", "secure")
            )
        height = raw.get("height")
        result.append(
            Format(
                url=raw["url"],
                ext=raw.get("ext") or "mp4",
                height=int(height) if height else None,
                filesize=raw.get("filesize") or raw.get("filesize_approx"),
                format_id=raw.get("format_id"),
                direct=(raw.get("protocol") or "https") in ("http", "https"),
                has_video=vcodec != "none",
                has_audio=acodec != "none",
                bitrate=raw.get("tbr") or 0.0,
                headers=headers,
            )
        )
    return result


def _main_entry(info: dict) -> dict:
    """Pick the real video when a page resolves to several."""
    entries = [e for e in info["entries"] if e] if "entries" in info else [info]
    if len(entries) == 1:
        return entries[0]  # a short clip on its own is what was asked for
    real = [
        e
        for e in entries
        if (e.get("duration") is None or e["duration"] > _MIN_DURATION)
        and not _JUNK_URL.search(e.get("url") or "")
    ]
    if not real:
        raise ResolveError("no downloadable video found on this page")
    return max(real, key=lambda e: e.get("duration") or 0)


async def _run_extractor(
    url: str,
    args: list[str],
    on_process_started: Callable[[asyncio.subprocess.Process], None] | None,
) -> dict:
    process = await asyncio.create_subprocess_exec(
        *yt_dlp_command(),
        "-J",
        "--no-playlist",
        "--socket-timeout", "30",
        "--extractor-retries", "3",
        *args,
        "--", url,
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        env=subprocess_env(),
        **NO_WINDOW_KWARGS,
    )
    if on_process_started is not None:
        on_process_started(process)
    try:
        stdout, stderr = await asyncio.wait_for(process.communicate(), timeout=_EXTRACT_TIMEOUT_SECONDS)
    except asyncio.TimeoutError:
        kill_process_tree(process)
        await process.wait()
        raise ResolveError(f"timed out after {int(_EXTRACT_TIMEOUT_SECONDS)}s reading the page") from None

    if process.returncode != 0:
        lines = stderr.decode(errors="replace").strip().splitlines()
        errors = [line for line in lines if line.startswith("ERROR:")]
        raise ResolveError("\n".join(errors or lines[-5:]) or "yt-dlp failed")
    try:
        return _main_entry(json.loads(stdout.decode(errors="replace")))
    except ValueError as exc:
        raise ResolveError("no downloadable video found on this page") from exc


async def _extract_info(
    url: str,
    args: list[str],
    on_process_started: Callable[[asyncio.subprocess.Process], None] | None,
) -> dict:
    try:
        return await _run_extractor(url, args, on_process_started)
    except ResolveError as failure:
        if not _BLOCKED.search(str(failure)):
            raise
        # Some sites only answer something that looks like a real browser.
        try:
            return await _run_extractor(url, [*args, "--impersonate", "chrome"], on_process_started)
        except ResolveError:
            raise failure from None


async def _extract(
    url: str,
    proxy: str | None,
    on_process_started: Callable[[asyncio.subprocess.Process], None] | None,
    hints: Hints,
) -> Media:
    with tempfile.TemporaryDirectory() as tmp:
        args = [*net.yt_dlp_proxy_args(proxy), *hints.yt_dlp_args(Path(tmp))]
        info = None
        # Signed-in requests are left to the clients that accept cookies.
        if _site(url) in _YOUTUBE and not hints.cookies:
            with contextlib.suppress(ResolveError):
                quick = await _run_extractor(url, [*args, "--extractor-args", _QUICK_YOUTUBE], on_process_started)
                if any((f.height or 0) > 360 for f in _formats(quick)):
                    info = quick
        if info is None:
            info = await _extract_info(url, args, on_process_started)

    return Media(
        url=url,
        title=info.get("title"),
        duration=info.get("duration"),
        thumbnail=info.get("thumbnail"),
        formats=_formats(info),
        info=info,
    )


def _from_post(url: str, post: gallery.Post) -> Media:
    formats = [Format(url=i.url, ext=i.ext, headers=i.headers) for i in post.items]
    pictures = [i.url for i in post.items if i.ext in gallery.IMAGE_EXTENSIONS]
    single = post.items[0] if len(post.items) == 1 else None
    return Media(
        url=url,
        kind=FILE if single else GALLERY,
        title=f"{post.title}.{single.ext}" if single else post.title,
        thumbnail=pictures[0] if pictures else None,
        formats=formats,
    )


async def _from_social(
    url: str,
    proxy: str | None,
    on_process_started: Callable[[asyncio.subprocess.Process], None] | None,
    hints: Hints,
) -> Media:
    """A post can hold a video, photos or both. gallery-dl sees all of them;
    yt-dlp offers the qualities of a single video."""
    post, failure = None, None

    async def look_for_files() -> None:
        nonlocal post, failure
        try:
            post = await gallery.extract(url, proxy=proxy, hints=hints, on_process_started=on_process_started)
        except gallery.GalleryError as exc:
            failure = exc

    video_link = gallery.is_video_link(url)
    if not video_link:
        await look_for_files()
        if post and (post.has_photos or len(post.items) > 1):
            return _from_post(url, post)
    try:
        return await _extract(url, proxy, on_process_started, hints)
    except ResolveError as no_video:
        if video_link:
            await look_for_files()
        if post is None:
            loop = asyncio.get_running_loop()
            post = await loop.run_in_executor(None, gallery.instagram_photo, url, proxy)
        if post:
            return _from_post(url, post)
        # For a photo post, what stopped gallery-dl is the useful reason.
        if failure and not video_link:
            raise ResolveError(str(failure)) from no_video
        raise


async def _from_page_sources(
    url: str,
    proxy: str | None,
    on_process_started: Callable[[asyncio.subprocess.Process], None] | None,
    hints: Hints,
) -> Media | None:
    """For players yt-dlp doesn't know: try the streams and frames on the page."""
    loop = asyncio.get_running_loop()
    meta = await loop.run_in_executor(None, lambda: fetch_page_meta(url, proxy=proxy, hints=hints))
    referred = replace(hints, referer=url)
    for candidate in [*meta.media_links, *meta.frames]:
        try:
            media = await _extract(candidate, proxy, on_process_started, referred)
        except ResolveError:
            continue
        # The page stays the identity: stream addresses often change per visit.
        media.url, media.source = url, candidate
        media.title = meta.title or media.title
        media.thumbnail = media.thumbnail or meta.thumbnail
        return media
    return None


def look_up(url: str, *, proxy: str | None, hints: Hints) -> asyncio.Task:
    """resolve() for the Add window, kept so the download doesn't repeat it."""
    now = time.monotonic()
    for old in [u for u, (when, *_) in _lookups.items() if now - when > _LOOKUP_KEPT_SECONDS]:
        del _lookups[old]
    task = asyncio.create_task(resolve(url, proxy=proxy, hints=hints))
    _lookups[url] = (now, proxy, hints, task)
    return task


def claim(url: str, proxy: str | None, hints: Hints) -> asyncio.Task | None:
    """The Add window's lookup, once, if it still applies. A retry looks again."""
    kept = _lookups.pop(url, None)
    if kept is None:
        return None
    when, kept_proxy, kept_hints, task = kept
    stale = time.monotonic() - when > _LOOKUP_KEPT_SECONDS
    return None if stale or (kept_proxy, kept_hints) != (proxy, hints) else task


async def resolve(
    url: str,
    *,
    proxy: str | None = None,
    on_process_started: Callable[[asyncio.subprocess.Process], None] | None = None,
    hints: Hints = NO_HINTS,
) -> Media:
    loop = asyncio.get_running_loop()
    if gallery.handles(url):
        media = await _from_social(url, proxy, on_process_started, hints)
        if hints.title and media.kind == VIDEO:
            media.title = hints.title
        return media
    media = None
    if _site(url) not in _KNOWN_SITES:
        media = await loop.run_in_executor(None, _sniff_file, url, proxy, hints)
        if media is None:
            media = await loop.run_in_executor(None, _from_page_links, url, proxy, hints)
    if media is None:
        try:
            media = await _extract(url, proxy, on_process_started, hints)
        except ResolveError as failure:
            if not _NOTHING_FOUND.search(str(failure)):
                raise
            media = await _from_page_sources(url, proxy, on_process_started, hints)
            if media is None:
                raise
        if media.thumbnail is None:
            meta = await loop.run_in_executor(None, lambda: fetch_page_meta(url, proxy=proxy, hints=hints))
            media.thumbnail = meta.thumbnail
    # A captured stream is often just "master" or "index"; the page knows better.
    if hints.title and media.kind == VIDEO:
        media.title = hints.title
    return media
