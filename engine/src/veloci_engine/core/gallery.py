"""Photos and albums from social sites, through gallery-dl.

gallery-dl is GPL and ships as its own program beside the engine; we only read
what it prints.
"""

from __future__ import annotations

import asyncio
import html
import json
import re
import sys
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable
from urllib.parse import urlparse

from curl_cffi import requests

from veloci_engine.core import net
from veloci_engine.core.hints import Hints
from veloci_engine.core.interpreter import gallery_dl_command, subprocess_env
from veloci_engine.core.process import NO_WINDOW_KWARGS, kill_process_tree

IMAGE_EXTENSIONS = {"jpg", "jpeg", "png", "webp", "gif", "avif", "heic", "bmp"}

_SITES = {
    "instagram.com", "tiktok.com", "vm.tiktok.com", "twitter.com", "x.com", "reddit.com", "old.reddit.com",
    "redd.it", "facebook.com", "pinterest.com", "pin.it", "imgur.com", "flickr.com", "deviantart.com",
    "bsky.app", "tumblr.com",
}
_VIDEO_PATH = re.compile(r"/(reels?|video|tv|watch|shorts|videos)(/|$)", re.IGNORECASE)
# A profile link could otherwise list thousands of files.
_MOST_FILES = "1-200"
_TIMEOUT_SECONDS = 60.0


class GalleryError(Exception):
    pass


@dataclass
class Item:
    url: str
    ext: str
    headers: dict = field(default_factory=dict)


@dataclass
class Post:
    title: str
    items: list[Item]

    @property
    def has_photos(self) -> bool:
        return any(item.ext in IMAGE_EXTENSIONS for item in self.items)


def _host(url: str) -> str:
    return (urlparse(url).hostname or "").removeprefix("www.").removeprefix("m.")


def handles(url: str) -> bool:
    host = _host(url)
    return host in _SITES or host.endswith(".pinterest.com")


def is_video_link(url: str) -> bool:
    return bool(_VIDEO_PATH.search(urlparse(url).path)) or _host(url) == "fb.watch"


def _title(meta: dict) -> str:
    for key in ("title", "description", "content", "desc"):
        text = re.sub(r"https?://\S+", "", str(meta.get(key) or "")).strip()
        if text:
            return text.splitlines()[0][:80].strip()
    return f"{meta.get('category', 'post')} {meta.get('id') or meta.get('tweet_id') or ''}".strip()


def _post(messages: list, url: str, hints: Hints) -> Post | None:
    items, title, failure = [], None, None
    for message in messages:
        if message[0] == -1:
            failure = message[1].get("message") or message[1].get("error")
        # "ytdl:" addresses are videos that yt-dlp has to fetch.
        elif message[0] == 3 and message[1].startswith("http"):
            meta = message[2]
            ext = str(meta.get("extension") or "jpg").lower().replace("jpeg", "jpg")
            headers = {"Referer": url, **hints.headers(), **(meta.get("_http_headers") or {})}
            items.append(Item(message[1], ext, headers))
            title = title or _title(meta)
    if not items:
        if failure:
            raise GalleryError(str(failure))
        return None
    return Post(title or "post", items)


async def extract(
    url: str,
    *,
    proxy: str | None,
    hints: Hints,
    on_process_started: Callable[[asyncio.subprocess.Process], None] | None = None,
) -> Post | None:
    """The files of a post, or None if gallery-dl has nothing to offer."""
    with tempfile.TemporaryDirectory() as tmp:
        args = [*gallery_dl_command(), "--config-ignore", "--dump-json", "--range", _MOST_FILES]
        if net.has_ipv4():
            args.append("--force-ipv4")
        if proxy:
            # "socks5h" makes the proxy look the name up too, as the other clients do.
            args += ["--proxy", proxy.replace("socks5://", "socks5h://")]
        cookies = Path(tmp) / "cookies.txt"
        hints.yt_dlp_args(Path(tmp))  # writes the cookie file, in the format both read
        if cookies.exists():
            args += ["--cookies", str(cookies)]
        process = await asyncio.create_subprocess_exec(
            *args, url,
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            env=subprocess_env(),
            **NO_WINDOW_KWARGS,
        )
        if on_process_started is not None:
            on_process_started(process)
        try:
            stdout, stderr = await asyncio.wait_for(process.communicate(), timeout=_TIMEOUT_SECONDS)
        except asyncio.TimeoutError:
            kill_process_tree(process)
            await process.wait()
            raise GalleryError(f"timed out after {int(_TIMEOUT_SECONDS)}s reading the post") from None
    try:
        messages = json.loads(stdout.decode(errors="replace"))
    except ValueError:
        lines = stderr.decode(errors="replace").strip().splitlines()
        raise GalleryError(lines[-1] if lines else "gallery-dl failed") from None
    return _post(messages, url, hints)


def instagram_photo(url: str, proxy: str | None) -> Post | None:
    """A public post's first photo, which Instagram shows without signing in."""
    if _host(url) != "instagram.com" or not urlparse(url).path.startswith("/p/"):
        return None
    try:
        page = requests.get(url, impersonate="chrome", timeout=20, proxy=proxy).text
    except requests.RequestsError:
        return None
    found = dict(re.findall(r'property="og:(image|title)" content="([^"]*)"', page))
    image = html.unescape(found.get("image", ""))
    if "scontent" not in image:
        return None
    title = html.unescape(found.get("title", "")).splitlines()
    return Post(f"{title[0][:60] if title else 'Instagram photo'} (first photo)", [Item(image, "jpg")])
