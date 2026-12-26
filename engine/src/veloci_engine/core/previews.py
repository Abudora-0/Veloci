"""Small preview images for the list, cached in ~/.veloci/previews.

Everything here blocks, so call it from an executor.
"""

from __future__ import annotations

import hashlib
import subprocess
from pathlib import Path

import httpx

from veloci_engine.core import net
from veloci_engine.core.process import NO_WINDOW_KWARGS

DIRECTORY = Path.home() / ".veloci" / "previews"

VISUAL = {
    ".mp4", ".mkv", ".webm", ".mov", ".m4v", ".avi", ".wmv", ".flv", ".mpg", ".mpeg", ".3gp", ".ts",
    ".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".avif",
    ".mp3", ".m4a", ".flac", ".ogg", ".opus",  # cover art
}
_AUDIO = {".mp3", ".m4a", ".flac", ".ogg", ".opus"}
_IMAGES = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".avif"}

_SCALE = "scale=320:-2"
_MAX_BYTES = 8 * 1024 * 1024
_FFMPEG_TIMEOUT_SECONDS = 20


def path_for(url: str) -> Path:
    return DIRECTORY / f"{hashlib.sha1(url.encode()).hexdigest()}.jpg"


def existing(url: str) -> str | None:
    path = path_for(url)
    return str(path) if path.exists() else None


def move(url: str, new_url: str) -> None:
    if path_for(url).exists():
        path_for(url).replace(path_for(new_url))


def remove(url: str) -> None:
    path_for(url).unlink(missing_ok=True)


def _shrink(source: Path, url: str, *before_input: str) -> str | None:
    """One frame of source as a small JPEG, or None if it has no picture."""
    DIRECTORY.mkdir(parents=True, exist_ok=True)
    target = path_for(url)
    unfinished = target.with_suffix(".tmp.jpg")
    try:
        subprocess.run(
            ["ffmpeg", "-nostdin", "-v", "error", "-y", *before_input, "-i", str(source),
             "-an", "-frames:v", "1", "-vf", _SCALE, "-q:v", "5", str(unfinished)],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=_FFMPEG_TIMEOUT_SECONDS,
            check=True,
            **NO_WINDOW_KWARGS,
        )
        if unfinished.stat().st_size == 0:
            return None
        unfinished.replace(target)
        return str(target)
    except (OSError, subprocess.SubprocessError):
        return None
    finally:
        unfinished.unlink(missing_ok=True)


def from_file(source: Path, url: str, duration: float | None = None) -> str | None:
    """A frame from a file on disk. Also works on a partial one whose start is there."""
    partial = source.suffix == ".part"
    suffix = Path(source.stem if partial else source.name).suffix.lower()
    if suffix not in VISUAL or not source.exists():
        return None
    # Only the start of a partial file can be trusted.
    if partial or suffix in _AUDIO | _IMAGES:
        return _shrink(source, url)
    # Films open on black, so look a little way in, then settle for the start.
    seek = min(duration * 0.1, 60) if duration else 5
    for position in (seek, 0):
        if preview := _shrink(source, url, "-ss", f"{position:.1f}"):
            return preview
    return None


def from_web(image: str, url: str, *, proxy: str | None = None) -> str | None:
    """The site's own thumbnail. Many only serve it with their page as referer."""
    DIRECTORY.mkdir(parents=True, exist_ok=True)
    download = path_for(url).with_suffix(".download")
    try:
        with net.client(proxy, timeout=15.0) as client:
            with client.stream("GET", image, headers={"Referer": url}) as response:
                response.raise_for_status()
                size = 0
                with open(download, "wb") as file:
                    for data in response.iter_bytes():
                        size += len(data)
                        if size > _MAX_BYTES:
                            return None
                        file.write(data)
        return _shrink(download, url)
    except (httpx.HTTPError, httpx.InvalidURL, OSError):
        return None
    finally:
        download.unlink(missing_ok=True)
