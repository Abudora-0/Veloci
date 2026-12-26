"""Turn raw yt-dlp/httpx errors into something a person can act on."""

from __future__ import annotations

import re

# (pattern, message, worth retrying automatically)
_RULES: list[tuple[str, str, bool]] = [
    (r"socksio", "SOCKS proxy support isn't installed. Run uv sync in the engine folder.", False),
    (r"proxy", "The proxy didn't respond. Check its address in Settings.", True),
    (r"not a bot", "YouTube wants proof this connection isn't a bot. It usually passes in a few hours, or use a proxy.", False),
    (r"ip address is blocked", "The site refuses this post from your network. Try through a proxy.", False),
    (
        r"\b401\b|unauthorized|authentication is required|blocked by network security",
        "This site wants a sign-in. Add it in Settings under Site logins, or send the link from the Veloci extension.",
        False,
    ),
    (r"cloudflare|challenge", "The site is showing a bot check that only a browser can pass.", False),
    (r"\b403\b", "The site refused the download (403). Send it from the browser extension, or try a proxy.", False),
    (r"\b404\b|\b410\b", "Not found. The video was probably removed.", False),
    (r"\b429\b", "The site says too many requests. Lower parallel downloads and retry.", True),
    (r"\b50[0-4]\b", "The site is having trouble. Retry in a while.", True),
    (
        r"sign in|log in|login required|cookies",
        "This video needs a signed-in account. Sign in with your browser, then send it from the Veloci extension.",
        False,
    ),
    (r"\bdrm\b", "This video is DRM protected and can't be downloaded.", False),
    (r"no space left|errno 28|disk full", "The disk is full.", False),
    (r"permission denied|access is denied|errno 13", "Can't write to the destination folder.", False),
    (r"ffmpeg is not installed|ffmpeg not found", "This video needs ffmpeg, which isn't installed.", False),
    (
        r"unsupported url|no downloadable video|no video formats|unable to extract",
        "No downloadable video was found on this page.",
        False,
    ),
    (
        r"timed out|timeout|stalled|connecterror|connection (reset|refused|closed|aborted)|getaddrinfo|"
        r"name resolution|remoteprotocolerror|readerror|10054|10060|empty response|unexpected_eof|ssl:",
        "Couldn't reach the site. If it's blocked on your network, turn on a proxy such as Cloudflare WARP (Settings, Proxy).",
        True,
    ),
]


# How a site that the network blocks tends to fail.
_LOOKS_BLOCKED = re.compile(
    r"timed out|timeout|stalled|connecterror|connection (reset|refused|closed|aborted)|getaddrinfo|"
    r"name resolution|remoteprotocolerror|readerror|10054|10060|unexpected_eof|ssl:|ip address is blocked|"
    r"blocked by network|not a bot|\b403\b|\b451\b"
)


def looks_blocked(raw: str) -> bool:
    return bool(_LOOKS_BLOCKED.search(re.sub(r"https?://\S+", "", raw).lower()))


def explain(raw: str) -> tuple[str, bool]:
    """(plain message, whether an automatic retry makes sense)."""
    # URLs are dropped before matching so their digits can't look like a status.
    searchable = re.sub(r"https?://\S+", "", raw).lower()
    for pattern, message, transient in _RULES:
        if re.search(pattern, searchable):
            return message, transient
    lines = [line.strip() for line in raw.splitlines() if line.strip()]
    return (lines[0][:160] if lines else "Download failed."), False
