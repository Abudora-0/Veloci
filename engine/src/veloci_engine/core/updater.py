"""Keep yt-dlp current: video sites change far more often than Veloci does.

A newer official yt-dlp.exe is saved next to the queue database and used instead
of the bundled copy.
"""

from __future__ import annotations

import hashlib
import os
import time
from pathlib import Path

from yt_dlp.version import __version__ as BUNDLED_VERSION

from veloci_engine.core import net

_RELEASE_URL = "https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest"
_ASSET = "yt-dlp.exe"
_SUMS = "SHA2-256SUMS"
_CHECK_EVERY_SECONDS = 24 * 3600

BIN_DIR = Path.home() / ".veloci" / "bin"
_EXE = BIN_DIR / _ASSET
_VERSION_FILE = BIN_DIR / "yt-dlp.version"
_CHECKED_FILE = BIN_DIR / "yt-dlp.checked"


def _key(version: str) -> tuple[int, ...]:
    return tuple(int(part) for part in version.split(".") if part.isdigit())


def _downloaded_version() -> str | None:
    if not _EXE.exists():
        return None
    try:
        return _VERSION_FILE.read_text().strip()
    except OSError:
        return None


def installed() -> Path | None:
    """The downloaded yt-dlp, if it is newer than the bundled one."""
    version = _downloaded_version()
    return _EXE if version and _key(version) > _key(BUNDLED_VERSION) else None


def current_version() -> str:
    return _downloaded_version() if installed() else BUNDLED_VERSION


def due() -> bool:
    try:
        return time.time() - _CHECKED_FILE.stat().st_mtime > _CHECK_EVERY_SECONDS
    except OSError:
        return True


def update(proxy: str | None) -> str | None:
    """Install the latest release if it is newer. Returns its version, else None."""
    with net.client(proxy, timeout=60.0, headers={"User-Agent": "veloci"}) as client:
        response = client.get(_RELEASE_URL, headers={"Accept": "application/vnd.github+json"})
        response.raise_for_status()
        release = response.json()
        version = release["tag_name"]
        BIN_DIR.mkdir(parents=True, exist_ok=True)
        if _key(version) <= _key(current_version()):
            _CHECKED_FILE.touch()
            return None

        assets = {asset["name"]: asset["browser_download_url"] for asset in release["assets"]}
        sums = client.get(assets[_SUMS])
        sums.raise_for_status()
        expected = next(
            (line.split()[0] for line in sums.text.splitlines() if line.split()[1:] == [_ASSET]), None
        )
        if expected is None:
            raise ValueError("the release has no checksum for yt-dlp.exe")

        partial = BIN_DIR / f"{_ASSET}.new"
        digest = hashlib.sha256()
        with client.stream("GET", assets[_ASSET]) as download, open(partial, "wb") as file:
            download.raise_for_status()
            for data in download.iter_bytes():
                digest.update(data)
                file.write(data)
        if digest.hexdigest() != expected.lower():
            partial.unlink()
            raise ValueError("the downloaded yt-dlp.exe failed its checksum")

        os.replace(partial, _EXE)
        _VERSION_FILE.write_text(version)
        _CHECKED_FILE.touch()
        return version
