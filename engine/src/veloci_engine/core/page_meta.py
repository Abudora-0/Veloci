"""Page scraping: title, poster image and per-quality file links.

Many sites link every quality as a plain file ("play_480p.mp4", a "Download
720p" button, <source res="360">) that yt-dlp's generic scraper misses.
Downloading the right one directly avoids re-encoding a bigger file later.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from urllib.parse import urljoin, urlparse

import httpx
from selectolax.parser import HTMLParser

from veloci_engine.core import net
from veloci_engine.core.hints import NONE as NO_HINTS
from veloci_engine.core.hints import Hints

# play_480p.mp4, clip-720p.mp4, movie_1080.mp4
_NAMED_QUALITY = re.compile(r"(?:[_-]|/play_)(2160|1440|1080|720|480|360|240)p?\.(?:mp4|webm)/?$", re.IGNORECASE)
_LABEL_QUALITY = re.compile(r"\b(2160|1440|1080|720|480|360|240)p\b", re.IGNORECASE)
_VIDEO_PATH = re.compile(r"\.(?:mp4|webm)/?$", re.IGNORECASE)
# Stream and file addresses anywhere in the page, including inside player scripts.
_MEDIA_URL = re.compile(r"""https?://[^"'\s<>\\]+?\.(?:m3u8|mpd|mp4)(?:\?[^"'\s<>\\]*)?(?=["'\s<>\\]|$)""")
_MAX_CANDIDATES = 4


@dataclass
class PageMeta:
    title: str | None = None
    thumbnail: str | None = None
    quality_links: dict[int, str] = field(default_factory=dict)  # height -> url
    media_links: list[str] = field(default_factory=list)  # anything that looks like a video
    frames: list[str] = field(default_factory=list)  # embedded players


def _quality_links(tree: HTMLParser, base: str) -> dict[int, str]:
    links: dict[int, str] = {}
    candidates = [(a, a.attributes.get("href"), a.text() or "") for a in tree.css("a[href]")]
    for source in tree.css("video source[src]"):
        attrs = source.attributes
        label = " ".join(filter(None, (attrs.get("label"), attrs.get("title"))))
        res = attrs.get("res") or attrs.get("size")
        if res and res.isdigit():
            label = f"{res}p"
        candidates.append((source, attrs.get("src"), label))

    for _, href, label in candidates:
        if not href:
            continue
        url = urljoin(base, href)
        path = urlparse(url).path
        named = _NAMED_QUALITY.search(path)
        labelled = _LABEL_QUALITY.search(label) if _VIDEO_PATH.search(path) else None
        match = named or labelled
        if match:
            links.setdefault(int(match.group(1)), url)
    return links


def _media_links(html: str) -> list[str]:
    # Player configs often escape slashes: https:\/\/host\/video.m3u8
    found = dict.fromkeys(_MEDIA_URL.findall(html.replace("\\/", "/")))
    # Playlists first: they usually carry every quality.
    return sorted(found, key=lambda link: ".mp4" in link)[:_MAX_CANDIDATES]


def _frames(tree: HTMLParser, base: str) -> list[str]:
    links = (urljoin(base, node.attributes.get("src") or "") for node in tree.css("iframe[src]"))
    return list(dict.fromkeys(link for link in links if link.startswith("http") and link != base))[:_MAX_CANDIDATES]


def fetch_page_meta(
    url: str, *, proxy: str | None = None, timeout: float = 8.0, hints: Hints = NO_HINTS
) -> PageMeta:
    """Best-effort: an unreachable page just yields an empty result."""
    try:
        with net.client(proxy, timeout=timeout, cookies=hints.jar(), auth=hints.auth()) as client:
            # Streamed so that a direct media url is rejected on its headers
            # instead of the whole video being read into memory.
            with client.stream("GET", url, headers=hints.headers()) as response:
                if response.status_code != 200 or "html" not in response.headers.get("content-type", ""):
                    return PageMeta()
                response.read()
            tree = HTMLParser(response.text)
            base = str(response.url)
    except (httpx.HTTPError, httpx.InvalidURL):
        return PageMeta()

    def content(selector: str) -> str:
        node = tree.css_first(selector)
        return (node.attributes.get("content") or "").strip() if node is not None else ""

    title = content('meta[property="og:title"]')
    if not title and (node := tree.css_first("title")) is not None:
        title = node.text().strip()

    image = content('meta[property="og:image"]') or content('meta[name="twitter:image"]')
    thumbnail = urljoin(base, image) if image else None
    if thumbnail and not thumbnail.startswith(("http://", "https://")):
        thumbnail = None
    return PageMeta(
        title=title or None,
        thumbnail=thumbnail,
        quality_links=_quality_links(tree, base),
        media_links=_media_links(response.text),
        frames=_frames(tree, base),
    )
