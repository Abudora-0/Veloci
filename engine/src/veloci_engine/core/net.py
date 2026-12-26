"""Proxy settings, applied per request so nothing changes system-wide."""

from __future__ import annotations

import socket
from dataclasses import dataclass

import httpx

from veloci_engine.extractors.common import DEFAULT_HEADERS

OFF = "off"
PAGES = "pages"  # proxy opens the site, files download directly
ALL = "all"
AUTO = "auto"  # direct, and a proxy only for sites that turn out to be blocked

# Where the usual free proxy programs listen on this computer.
_LOCAL_PROXIES = (
    ("socks5://127.0.0.1:40000", "Cloudflare WARP"),
    ("socks5://127.0.0.1:9150", "Tor Browser"),
    ("socks5://127.0.0.1:9050", "Tor"),
    ("socks5://127.0.0.1:10808", "v2rayN"),
    ("http://127.0.0.1:7890", "Clash"),
    ("socks5://127.0.0.1:2080", "NekoRay"),
)


def prefer_ipv4() -> None:
    """Try IPv4 addresses first. On networks whose IPv6 route hangs, every
    connection otherwise waits about 20s before falling back."""
    lookup = socket.getaddrinfo

    def ipv4_first(*args, **kwargs):
        return sorted(lookup(*args, **kwargs), key=lambda found: found[0] != socket.AF_INET)

    socket.getaddrinfo = ipv4_first


def find_local_proxy() -> tuple[str, str] | None:
    """(address, name) of a proxy program that is running right now."""
    for url, name in _LOCAL_PROXIES:
        host, _, port = url.rpartition("/")[2].rpartition(":")
        try:
            with socket.create_connection((host, int(port)), timeout=0.3):
                return url, name
        except OSError:
            continue
    return None


def has_ipv4() -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        try:
            probe.connect(("8.8.8.8", 53))  # sends nothing, only picks a route
        except OSError:
            return False
    return True


@dataclass(frozen=True)
class Network:
    proxy_url: str | None = None
    mode: str = OFF

    @property
    def page_proxy(self) -> str | None:
        return self.proxy_url if self.mode in (PAGES, ALL) else None

    @property
    def media_proxy(self) -> str | None:
        return self.proxy_url if self.mode == ALL else None


def client(
    proxy: str | None,
    *,
    timeout: float = 20.0,
    headers: dict | None = None,
    cookies: httpx.Cookies | None = None,
    auth: httpx.Auth | None = None,
) -> httpx.Client:
    try:
        return httpx.Client(
            headers=headers or DEFAULT_HEADERS,
            cookies=cookies,
            auth=auth,
            proxy=proxy,
            follow_redirects=True,
            timeout=timeout,
        )
    except ImportError as exc:
        raise httpx.ProxyError("SOCKS proxy support (socksio) isn't installed; run `uv sync`") from exc
    except ValueError as exc:
        raise httpx.ProxyError(f"invalid proxy address: {proxy}") from exc


def yt_dlp_proxy_args(proxy: str | None) -> list[str]:
    return ["--proxy", proxy] if proxy else []
