"""Download one url: resolve it, pick the quality, transfer, optionally convert.

Plain files go through the multi-connection downloader (segmented.py).
Streams (HLS/DASH) and separate video+audio go through a yt-dlp subprocess,
which also merges them.
"""

from __future__ import annotations

import asyncio
import contextlib
import functools
import glob
import hashlib
import json
import re
import shutil
import tempfile
import threading
import time
from collections import deque
from concurrent.futures import Executor, ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

import httpx

from veloci_engine.core import net, resolver, segmented
from veloci_engine.core.hints import NONE as NO_HINTS
from veloci_engine.core.hints import Hints
from veloci_engine.core.interpreter import subprocess_env, yt_dlp_command
from veloci_engine.core.net import Network
from veloci_engine.core.process import NO_WINDOW_KWARGS, kill_process_tree

# "|" can't appear in any of yt-dlp's progress fields, unlike spaces.
_PROGRESS_PREFIX = "VELOCI_PROGRESS|"
_FILEPATH_PREFIX = "VELOCI_FILEPATH "

# A yt-dlp that prints nothing for this long is stuck on a dead connection.
_STALL_TIMEOUT_SECONDS = 90.0
_FFPROBE_TIMEOUT_SECONDS = 20.0
_FFMPEG_TIMEOUT_SECONDS = 1200.0
_ALBUM_FILES_AT_ONCE = 4

_UNSAFE_FILENAME_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')

ProgressCallback = Callable[[str, dict], None]
ProcessCallback = Callable[[asyncio.subprocess.Process], None]


@dataclass
class Options:
    quality: str = "best"
    connections: int = 8
    limiter: segmented.RateLimiter = field(default_factory=segmented.RateLimiter)  # for all downloads
    sharing: Callable[[], int] = lambda: 1  # how many downloads the limit is split between
    convert: bool = False  # re-encode when the site has nothing small enough
    network: Network = field(default_factory=Network)
    hints: Hints = NO_HINTS
    sort_folders: bool = False  # Video, Music and so on under the chosen folder


@dataclass
class DownloadResult:
    success: bool
    dest_path: str | None = None
    error: str | None = None


def ffmpeg_available() -> bool:
    return shutil.which("ffmpeg") is not None and shutil.which("ffprobe") is not None


def _safe_name(text: str, limit: int) -> str:
    return _UNSAFE_FILENAME_CHARS.sub("_", text)[:limit].strip(" .") or "video"


_TYPE_FOLDERS = {
    "Video": "mp4 mkv avi mov wmv flv webm m4v mpg mpeg 3gp ts",
    "Music": "mp3 m4a aac flac wav ogg opus wma",
    "Pictures": "jpg jpeg png gif webp bmp svg avif heic",
    "Compressed": "zip rar 7z gz tar xz bz2 iso img",
    "Programs": "exe msi msix apk dmg pkg deb rpm",
    "Documents": "pdf epub doc docx xls xlsx ppt pptx txt csv rtf",
}


def _type_folder(media: resolver.Media, quality: str) -> str:
    if media.kind == resolver.GALLERY:
        return "Pictures"
    if media.kind == resolver.VIDEO:
        return "Music" if quality == resolver.AUDIO else "Video"
    extension = Path(media.title or "").suffix.lstrip(".").lower()
    return next((name for name, list_ in _TYPE_FOLDERS.items() if extension in list_.split()), "Other")


def _target_path(dest_dir: Path, media: resolver.Media, choice: resolver.Choice, quality: str) -> Path:
    tag = hashlib.sha1(media.url.encode()).hexdigest()[:8]
    if media.kind == resolver.GALLERY:
        return dest_dir / f"{_safe_name(media.title or 'post', 100)} [{tag}]"  # a folder
    if media.kind == resolver.FILE:
        name = _safe_name(media.title or "download", 150)
        target = dest_dir / name
        size = choice.video.filesize
        # Never overwrite a different file that happens to share the name.
        if target.exists() and target.stat().st_size != size:
            target = target.with_name(f"{target.stem} [{tag}]{target.suffix}")
        return target
    # The url tag keeps two videos with the same title apart.
    if quality == resolver.AUDIO:
        height = "audio "
    else:
        height = f"{choice.video.height}p " if choice.video.height else ""
    ext = "mp4" if choice.audio else choice.video.ext
    return dest_dir / f"{_safe_name(media.title or 'video', 110)} [{height}{tag}].{ext}"


def remove_partial_files(target: Path) -> None:
    """Delete what an unfinished download of target left behind."""
    if target.is_dir():  # an album: the finished files stay
        for path in target.glob("*.part*"):
            path.unlink(missing_ok=True)
        with contextlib.suppress(OSError):
            target.rmdir()  # only if nothing finished
        return
    ext = re.escape(target.suffix.lstrip("."))
    # ours: name.ext.part[.json]; yt-dlp: name.ext.ytdl, name.f137.mp4[.part]
    leftover = re.compile(rf"(?:{ext}(?:\.part.*|\.ytdl)|f[\w-]+\.\w+(?:\.part.*|\.ytdl)?)")
    prefix = f"{target.stem}."
    for path in target.parent.glob(f"{glob.escape(target.stem)}.*"):
        if leftover.fullmatch(path.name.removeprefix(prefix)):
            path.unlink(missing_ok=True)


# Tried in order; a hardware encoder that isn't there fails almost instantly.
_ENCODER_ATTEMPTS: list[list[str]] = [
    ["-c:v", "h264_nvenc", "-preset", "p4", "-cq", "23"],
    ["-c:v", "h264_qsv", "-preset", "medium", "-global_quality", "23"],
    ["-c:v", "h264_amf", "-quality", "balanced", "-qp_i", "23", "-qp_p", "23"],
    ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23"],
]


async def _probe_height(filepath: Path) -> int | None:
    try:
        process = await asyncio.create_subprocess_exec(
            "ffprobe", "-v", "error", "-select_streams", "v:0",
            "-show_entries", "stream=height", "-of", "csv=p=0", str(filepath),
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
            **NO_WINDOW_KWARGS,
        )
    except OSError:
        return None
    try:
        stdout, _ = await asyncio.wait_for(process.communicate(), timeout=_FFPROBE_TIMEOUT_SECONDS)
        return int(stdout.decode().strip().splitlines()[0])
    except asyncio.TimeoutError:
        kill_process_tree(process)
        await process.wait()
        return None
    except (ValueError, IndexError):
        return None


async def _try_encode(
    filepath: Path, tmp_path: Path, height: int, encoder_args: list[str], on_process_started: ProcessCallback | None
) -> bool:
    try:
        process = await asyncio.create_subprocess_exec(
            # -nostdin: otherwise ffmpeg reads the engine's inherited command pipe.
            "ffmpeg", "-nostdin", "-y", "-i", str(filepath),
            "-vf", f"scale=-2:{height}",
            *encoder_args,
            "-c:a", "aac", "-b:a", "128k",
            str(tmp_path),
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.DEVNULL,
            **NO_WINDOW_KWARGS,
        )
    except OSError:
        return False
    if on_process_started is not None:
        on_process_started(process)
    try:
        await asyncio.wait_for(process.wait(), timeout=_FFMPEG_TIMEOUT_SECONDS)
    except asyncio.TimeoutError:
        kill_process_tree(process)
        await process.wait()
        return False
    return process.returncode == 0 and tmp_path.exists()


async def _downscale_if_needed(
    filepath: Path, height: int, on_process_started: ProcessCallback | None, stop: threading.Event
) -> Path:
    """Re-encode down to height if the source is taller. Any failure keeps the
    original: a finished download is worth more than a smaller one."""
    actual = await _probe_height(filepath)
    if actual is None or actual <= height:
        return filepath

    tmp_path = filepath.with_name(f"{filepath.stem}.tmp{height}p.mp4")
    for encoder_args in _ENCODER_ATTEMPTS:
        if stop.is_set():
            return filepath
        encoded = await _try_encode(filepath, tmp_path, height, encoder_args, on_process_started)
        if encoded and not stop.is_set():
            break
        tmp_path.unlink(missing_ok=True)
    else:
        return filepath

    # A distinct name, so a later download of the original can't collide.
    final_path = filepath.with_name(f"{filepath.stem} [converted {height}p].mp4")
    tmp_path.replace(final_path)
    filepath.unlink()
    return final_path


async def _keep_only_sound(filepath: Path, on_process_started: ProcessCallback | None) -> Path:
    """For sites with no separate audio: take it out of the video as it is."""
    if await _probe_height(filepath) is None:
        return filepath
    audio_path = filepath.with_suffix(".m4a")
    for codec in (["copy"], ["aac", "-b:a", "192k"]):
        process = await asyncio.create_subprocess_exec(
            "ffmpeg", "-nostdin", "-y", "-i", str(filepath), "-vn", "-c:a", *codec, str(audio_path),
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.DEVNULL,
            **NO_WINDOW_KWARGS,
        )
        if on_process_started is not None:
            on_process_started(process)
        if await process.wait() == 0:
            filepath.unlink()
            return audio_path
    audio_path.unlink(missing_ok=True)
    raise RuntimeError("no sound could be taken from this video")


async def _run_yt_dlp(
    args: list[str], *, on_progress: Callable[[dict], None], on_process_started: ProcessCallback | None
) -> str | None:
    """Run yt-dlp, streaming progress. Returns the final path; raises on failure."""
    process = await asyncio.create_subprocess_exec(
        *args,
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        # Merged so a chatty stderr can't fill its pipe and stall the download.
        stderr=asyncio.subprocess.STDOUT,
        limit=1024 * 1024,
        env=subprocess_env(),
        **NO_WINDOW_KWARGS,
    )
    if on_process_started is not None:
        on_process_started(process)

    filepath: str | None = None
    output_tail: deque[str] = deque(maxlen=40)
    assert process.stdout is not None
    while True:
        try:
            raw_line = await asyncio.wait_for(process.stdout.readline(), timeout=_STALL_TIMEOUT_SECONDS)
        except asyncio.TimeoutError:
            kill_process_tree(process)
            await process.wait()
            raise RuntimeError(f"download stalled: no response for {int(_STALL_TIMEOUT_SECONDS)}s") from None
        if not raw_line:
            break
        line = raw_line.decode(errors="replace").strip()

        if line.startswith(_PROGRESS_PREFIX):
            fields = line[len(_PROGRESS_PREFIX):].split("|")
            if len(fields) == 5:
                percent, speed, eta, downloaded, total = (f.strip() for f in fields)
                on_progress(
                    {"percent": percent, "speed": speed, "eta": eta, "downloaded": downloaded, "total": total}
                )
        elif line.startswith(_FILEPATH_PREFIX):
            filepath = line[len(_FILEPATH_PREFIX):]
        elif line:
            output_tail.append(line)

    if await process.wait() != 0:
        errors = [line for line in output_tail if line.startswith("ERROR:")]
        raise RuntimeError("\n".join(errors or output_tail)[-2000:])
    return filepath


async def _first_that_works(run, args: list[str], attempts: list[list[str]], stop: threading.Event) -> str | None:
    """Try each way in turn; a partial file carries over to the next."""
    failure: RuntimeError | None = None
    for attempt in attempts:
        try:
            return await run([*args, *attempt])
        except RuntimeError as exc:
            if stop.is_set():
                raise
            # The first real reason is the useful one, not the last fallback's.
            failure = failure or exc
    raise failure


async def _download_with_yt_dlp(
    media: resolver.Media,
    choice: resolver.Choice,
    target: Path,
    options: Options,
    proxy: str | None,
    stop: threading.Event,
    on_progress: Callable[[dict], None],
    on_process_started: ProcessCallback | None,
) -> Path:
    args = [
        *yt_dlp_command(),
        "--progress",
        "--newline",
        "--socket-timeout", "30",
        "--retries", "10",
        "--fragment-retries", "10",
        "--retry-sleep", "exp=1:20",
        "--concurrent-fragments", str(options.connections),
        "--progress-template",
        "download:VELOCI_PROGRESS|%(progress._percent_str)s|%(progress._speed_str)s"
        "|%(progress._eta_str)s|%(progress._downloaded_bytes_str)s|%(progress._total_bytes_str)s",
        "--print", f"after_move:{_FILEPATH_PREFIX}%(filepath)s",
        "--merge-output-format", "mp4",
        # -P is taken literally; the name is a template, so "%" is doubled.
        "-P", str(target.parent),
        "-o", f"{target.stem.replace('%', '%%')}.%(ext)s",
        *net.yt_dlp_proxy_args(proxy),
    ]
    # yt-dlp runs on its own, so it gets its part of the limit when it starts.
    with options.limiter.lend(options.sharing()) as limit:
        if limit:
            args += ["--limit-rate", str(int(limit))]
        run = functools.partial(_run_yt_dlp, on_progress=on_progress, on_process_started=on_process_started)
        with tempfile.TemporaryDirectory() as tmp:
            args += options.hints.yt_dlp_args(Path(tmp))
            if media.info is None:
                filepath = await run([*args, "--referer", media.url, "--", choice.video.url])
            else:
                # Sort by resolution instead of forcing format ids: yt-dlp knows which
                # of a site's formats actually download.
                height = resolver.target_height(options.quality)
                if options.quality == resolver.AUDIO:
                    args += ["-f", "ba[ext=m4a]/ba/b"]
                elif options.quality == "worst":
                    args += ["-S", "+res,+size"]
                elif height:
                    args += ["-S", f"res:{height}"]
                if media.source:
                    args += ["--referer", media.url]
                # Reusing the extraction means a proxy used to open the site isn't
                # needed again for the files.
                info_path = Path(tmp) / "info.json"
                info_path.write_text(json.dumps(media.info), encoding="utf-8")
                fresh = ["--no-playlist", "--", media.source or media.url]
                attempts = [["--load-info-json", str(info_path)], fresh, ["--impersonate", "chrome", *fresh]]
                filepath = await _first_that_works(run, args, attempts, stop)

    result = Path(filepath) if filepath else target
    if not result.exists():
        raise RuntimeError("yt-dlp finished without writing a file")
    return result


async def _download_album(
    media: resolver.Media,
    folder: Path,
    options: Options,
    proxy: str | None,
    stop: threading.Event,
    on_progress: Callable[[dict], None],
) -> None:
    """Every file of a post into its own folder, a few at a time."""
    loop = asyncio.get_running_loop()
    folder.mkdir(parents=True, exist_ok=True)
    total = len(media.formats)
    finished = [False] * total
    received = 0
    started = time.monotonic()
    pool = ThreadPoolExecutor(_ALBUM_FILES_AT_ONCE, thread_name_prefix="album")

    async def fetch(number: int, item: resolver.Format) -> None:
        nonlocal received
        path = folder / f"{number + 1:02d}.{item.ext}"
        await loop.run_in_executor(
            pool,
            lambda: segmented.download(
                item.url,
                path,
                headers=item.headers,
                cookies=options.hints.jar(),
                auth=options.hints.auth(),
                proxy=proxy,
                connections=1,
                limiter=options.limiter,
                stop=stop,
            ),
        )
        finished[number] = True
        received += path.stat().st_size
        done = sum(finished)
        on_progress(
            {
                "percent": f"{done / total * 100:.1f}%",
                "speed": f"{segmented.human(received / max(time.monotonic() - started, 0.1))}/s",
                "eta": "-",
                "downloaded": segmented.human(received),
                "total": "N/A",
                "connections": min(_ALBUM_FILES_AT_ONCE, total - done),
            }
        )

    try:
        # Every file gets its turn before the first failure is reported.
        results = await asyncio.gather(*(fetch(n, f) for n, f in enumerate(media.formats)), return_exceptions=True)
    finally:
        pool.shutdown(wait=False)
    if failures := [r for r in results if isinstance(r, BaseException)]:
        raise failures[0]


async def _transfer(
    media: resolver.Media,
    choice: resolver.Choice,
    target: Path,
    options: Options,
    proxy: str | None,
    executor: Executor | None,
    stop: threading.Event,
    on_progress: Callable[[dict], None],
    on_process_started: ProcessCallback | None,
) -> Path:
    if media.kind == resolver.GALLERY:
        await _download_album(media, target, options, proxy, stop, on_progress)
        return target
    # A site's audio track is best left to yt-dlp, which knows how it is served.
    if not choice.direct or (options.quality == resolver.AUDIO and media.info):
        return await _download_with_yt_dlp(
            media, choice, target, options, proxy, stop, on_progress, on_process_started
        )

    loop = asyncio.get_running_loop()
    fetch = loop.run_in_executor(
        executor,
        lambda: segmented.download(
            choice.video.url,
            target,
            headers=choice.video.headers,
            cookies=options.hints.jar(),
            auth=options.hints.auth(),
            proxy=proxy,
            connections=options.connections,
            limiter=options.limiter,
            stop=stop,
            on_progress=lambda fields: loop.call_soon_threadsafe(on_progress, fields),
        ),
    )
    try:
        await fetch
    except httpx.HTTPError:
        if media.info is None or stop.is_set():
            raise
        # Some hosts only serve yt-dlp's own request pattern.
        return await _download_with_yt_dlp(
            media, choice, target, options, proxy, stop, on_progress, on_process_started
        )
    return target


async def _look_up(
    url: str, options: Options, stop: threading.Event, on_process_started: ProcessCallback | None
) -> resolver.Media | None:
    """None if stopped while waiting."""
    proxy = options.network.page_proxy
    if task := resolver.claim(url, proxy, options.hints):
        while not task.done():
            if stop.is_set():
                return None
            await asyncio.wait([task], timeout=0.2)
        # A failed lookup gets a second chance below.
        if task.exception() is None:
            return task.result()
    return await resolver.resolve(url, proxy=proxy, on_process_started=on_process_started, hints=options.hints)


async def download_one(
    url: str,
    dest_dir: Path,
    options: Options,
    *,
    title: str | None = None,
    executor: Executor | None = None,
    stop: threading.Event | None = None,
    on_progress: ProgressCallback | None = None,
    on_process_started: ProcessCallback | None = None,
    on_target: Callable[[Path], None] | None = None,
    on_media: Callable[[resolver.Media, resolver.Choice], None] | None = None,
    resume: Path | None = None,  # where an earlier attempt was writing
) -> DownloadResult:
    stop = stop or threading.Event()

    def report(fields: dict) -> None:
        if on_progress is not None and not stop.is_set():
            on_progress(url, fields)

    try:
        dest_dir.mkdir(parents=True, exist_ok=True)
        media = await _look_up(url, options, stop, on_process_started)
        if stop.is_set() or media is None:
            return DownloadResult(success=False)
        if title and media.title is None:
            media.title = title
        choice = resolver.choose(media, options.quality)
        if options.sort_folders:
            dest_dir = dest_dir / _type_folder(media, options.quality)
            dest_dir.mkdir(exist_ok=True)
        target = _target_path(dest_dir, media, choice, options.quality)
        # A new address for a half-downloaded file carries on into the same one.
        if resume and media.kind == resolver.FILE and segmented.part_path(resume).exists():
            target = resume
        if on_target is not None:
            on_target(target)
        if on_media is not None:
            on_media(media, choice)

        if target.exists() and media.kind == resolver.VIDEO:
            path = target
        else:
            args = (media, choice, target, options)
            hooks = (executor, stop, report, on_process_started)
            try:
                path = await _transfer(*args, options.network.media_proxy, *hooks)
            except (RuntimeError, httpx.HTTPError):
                # "pages" mode: some sites block the files too, or tie the link
                # to the address that asked for it.
                fallback = options.network.page_proxy
                if stop.is_set() or not fallback or options.network.media_proxy:
                    raise
                path = await _transfer(*args, fallback, *hooks)

        if options.quality == resolver.AUDIO and media.kind == resolver.VIDEO and not stop.is_set():
            path = await _keep_only_sound(path, on_process_started)
        height = resolver.target_height(options.quality)
        is_video = path.suffix.lower() in (".mp4", ".webm", ".m4v", ".mov", ".mkv")
        if options.convert and height and is_video and not stop.is_set():
            path = await _downscale_if_needed(path, height, on_process_started, stop)
        return DownloadResult(success=True, dest_path=str(path))
    except segmented.Stopped:
        return DownloadResult(success=False)
    except (resolver.ResolveError, RuntimeError, httpx.HTTPError, httpx.InvalidURL, OSError) as exc:
        return DownloadResult(success=False, error=f"{type(exc).__name__}: {exc}")
