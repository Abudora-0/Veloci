"""Proxy settings, applied per request so nothing changes system-wide."""

from __future__ import annotations

from dataclasses import dataclass

import httpx

from veloci_engine.extractors.common import DEFAULT_HEADERS

OFF = "off"
PAGES = "pages"  # proxy opens the site, files download directly
ALL = "all"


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
) -> httpx.Client:
    try:
        return httpx.Client(
            headers=headers or DEFAULT_HEADERS,
            cookies=cookies,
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
