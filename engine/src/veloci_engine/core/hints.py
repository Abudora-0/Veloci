"""What the browser knows about a link: referer, user agent, cookies and name.

The extension sends these so that downloads behind a sign-in or a hotlink check
work the way they did in the browser. Cookies are only ever held in memory and in
short-lived temp files.
"""

from __future__ import annotations

from dataclasses import dataclass
from http.cookiejar import Cookie
from pathlib import Path

import httpx


def _clean(value: object) -> str | None:
    """A header or cookie field, or None if it could break out of its line."""
    text = str(value or "")
    return text if text and not any(c in text for c in "\r\n\t\0") else None


@dataclass(frozen=True)
class Hints:
    referer: str | None = None
    user_agent: str | None = None
    title: str | None = None  # the page's title, better than a stream's file name
    filename: str | None = None  # the name the browser would have saved as
    cookies: tuple[dict, ...] = ()

    @classmethod
    def from_message(cls, data: dict | None) -> Hints:
        data = data or {}
        cookies = tuple(
            c for c in data.get("cookies") or () if isinstance(c, dict) and _clean(c.get("name")) and _clean(c.get("domain"))
        )
        return cls(
            referer=_clean(data.get("referer")),
            user_agent=_clean(data.get("user_agent")),
            title=_clean(data.get("title")),
            filename=_clean(data.get("filename")),
            cookies=cookies,
        )

    def headers(self) -> dict:
        headers = {}
        if self.referer:
            headers["Referer"] = self.referer
        if self.user_agent:
            headers["User-Agent"] = self.user_agent
        return headers

    def jar(self) -> httpx.Cookies:
        """Cookies scoped to their own domains, so a redirect can't leak them."""
        jar = httpx.Cookies()
        for c in self.cookies:
            domain = c["domain"]
            jar.jar.set_cookie(
                Cookie(
                    0, c["name"], _clean(c.get("value")) or "", None, False,
                    domain, True, domain.startswith("."),
                    _clean(c.get("path")) or "/", True,
                    bool(c.get("secure")), None, False, None, None, {},
                )
            )
        return jar

    def yt_dlp_args(self, directory: Path) -> list[str]:
        """Arguments for yt-dlp; directory holds the cookie file it needs."""
        args = []
        if self.referer:
            args += ["--referer", self.referer]
        if self.user_agent:
            args += ["--user-agent", self.user_agent]
        if self.cookies:
            path = directory / "cookies.txt"
            lines = ["# Netscape HTTP Cookie File"]
            for c in self.cookies:
                domain = c["domain"]
                lines.append(
                    "\t".join(
                        (
                            domain,
                            "TRUE" if domain.startswith(".") else "FALSE",
                            _clean(c.get("path")) or "/",
                            "TRUE" if c.get("secure") else "FALSE",
                            str(int(c.get("expirationDate") or 0)),
                            c["name"],
                            _clean(c.get("value")) or "",
                        )
                    )
                )
            path.write_text("\n".join(lines) + "\n", encoding="utf-8")
            args += ["--cookies", str(path)]
        return args


NONE = Hints()
