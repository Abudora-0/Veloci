"""Subprocess helpers shared by the downloader and the prober."""

from __future__ import annotations

import asyncio
import subprocess
import sys

# Without CREATE_NO_WINDOW every yt-dlp/ffmpeg/ffprobe spawn flashes a console.
NO_WINDOW_KWARGS: dict = {"creationflags": 0x0800_0000} if sys.platform == "win32" else {}


def kill_process_tree(process: asyncio.subprocess.Process) -> None:
    """Kill a process and its descendants.

    terminate() alone is not enough: a frozen build's yt-dlp is a bootloader
    plus a child, and yt-dlp itself can spawn ffmpeg.
    """
    if process.returncode is not None:
        return
    if sys.platform != "win32":
        process.kill()
        return
    subprocess.run(
        ["taskkill", "/F", "/T", "/PID", str(process.pid)],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
        **NO_WINDOW_KWARGS,
    )
