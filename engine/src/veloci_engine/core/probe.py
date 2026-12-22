"""Metadata for scanned videos: what would be downloaded, without downloading."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import Callable

from veloci_engine.core import resolver
from veloci_engine.core.hints import NONE as NO_HINTS
from veloci_engine.core.hints import Hints


@dataclass
class ProbeResult:
    url: str
    title: str | None = None
    duration: float | None = None
    filesize: int | None = None  # bytes, sometimes yt-dlp's estimate
    thumbnail: str | None = None
    error: str | None = None


async def probe_one(
    url: str, *, proxy: str | None = None, quality: str = "best", hints: Hints = NO_HINTS
) -> ProbeResult:
    try:
        media = await resolver.resolve(url, proxy=proxy, hints=hints)
        choice = resolver.choose(media, quality)
    except Exception as exc:
        return ProbeResult(url=url, error=str(exc))
    return ProbeResult(
        url=url,
        title=media.title,
        duration=media.duration,
        filesize=choice.filesize,
        thumbnail=media.thumbnail,
    )


async def probe_many(
    urls: list[str],
    *,
    on_result: Callable[[ProbeResult], None],
    proxy: str | None = None,
    quality: str = "best",
    concurrency: int = 5,
    hints: dict[str, Hints] | None = None,
) -> None:
    semaphore = asyncio.Semaphore(concurrency)

    async def _bounded(url: str) -> None:
        async with semaphore:
            result = await probe_one(url, proxy=proxy, quality=quality, hints=(hints or {}).get(url, NO_HINTS))
        on_result(result)

    await asyncio.gather(*(_bounded(url) for url in urls))
