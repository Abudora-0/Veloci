"""Multi-connection HTTP downloading.

The file is cut into many chunks that a few connections work through, so one
slow connection only holds up its own chunk. Progress is saved next to the
.part file, which makes pause and resume work across app restarts.
"""

from __future__ import annotations

import contextlib
import json
import os
import threading
import time
from pathlib import Path
from typing import Callable, Iterator

import httpx

from veloci_engine.core import net

_MIN_CHUNK = 1024 * 1024
_MAX_CHUNK = 16 * 1024 * 1024
_READ_SIZE = 64 * 1024
_CHUNK_ATTEMPTS = 5
_MAP_CELLS = 80
_TIMEOUT_SECONDS = 30.0

ProgressCallback = Callable[[dict], None]


class Stopped(Exception):
    """The caller asked to pause or cancel."""


class RateLimiter:
    """One speed limit, shared by every download that asks it."""

    def __init__(self, bytes_per_second: float | None = None) -> None:
        self.rate = bytes_per_second
        self._lent = 0.0
        self._lock = threading.Lock()
        self._ready_at = time.monotonic()

    @contextlib.contextmanager
    def lend(self, sharers: int) -> Iterator[float | None]:
        """An equal part of the limit, for a download in a process of its own."""
        part = self.rate / max(1, sharers) if self.rate else 0.0
        self._lent += part
        try:
            yield part or None
        finally:
            self._lent -= part

    def wait(self, size: int, stop: threading.Event) -> None:
        if not self.rate:
            return
        with self._lock:
            now = time.monotonic()
            rate = max(self.rate - self._lent, self.rate / 10)
            self._ready_at = max(self._ready_at, now) + size / rate
            delay = self._ready_at - now
        if delay > 0:
            stop.wait(delay)


def part_path(target: Path) -> Path:
    return target.with_name(target.name + ".part")


def state_path(target: Path) -> Path:
    return target.with_name(target.name + ".part.json")


def human(size: float) -> str:
    for unit in ("B", "KiB", "MiB", "GiB"):
        if size < 1024:
            return f"{size:.2f}{unit}"
        size /= 1024
    return f"{size:.2f}TiB"


def inspect(client: httpx.Client, url: str, headers: dict) -> tuple[int | None, bool, httpx.Headers]:
    """(size, supports ranges, response headers) without downloading the body."""
    request_headers = {**headers, "Range": "bytes=0-0", "Accept-Encoding": "identity"}
    with client.stream("GET", url, headers=request_headers) as response:
        response.raise_for_status()
        if response.status_code == 206:
            total = response.headers.get("content-range", "").rpartition("/")[2]
            return (int(total) if total.isdigit() else None), True, response.headers
        length = response.headers.get("content-length", "")
        return (int(length) if length.isdigit() else None), False, response.headers


class _Progress:
    def __init__(self, total: int | None, done: int, callback: ProgressCallback | None) -> None:
        self._total = total
        self._callback = callback
        self._samples = [(time.monotonic(), done)]

    def report(self, done: int, **extra) -> None:
        if self._callback is None:
            return
        now = time.monotonic()
        self._samples.append((now, done))
        # Speed over the last few seconds, so the number doesn't jitter.
        while len(self._samples) > 2 and now - self._samples[0][0] > 4:
            self._samples.pop(0)
        started, start_bytes = self._samples[0]
        speed = (done - start_bytes) / (now - started) if now > started else 0.0
        eta = int((self._total - done) / speed) if self._total and speed > 0 else None
        self._callback(
            {
                "percent": f"{done / self._total * 100:.1f}%" if self._total else "N/A",
                "speed": f"{human(speed)}/s",
                "eta": f"{eta // 60:02d}:{eta % 60:02d}" if eta is not None else "-",
                "downloaded": human(done),
                "total": human(self._total) if self._total else "N/A",
                **extra,
            }
        )


def _file_map(chunks: list[list[int]]) -> list[int]:
    """How full each stretch of the file is, in percent, start to end."""
    per_cell = -(-len(chunks) // _MAP_CELLS)
    cells = [chunks[i : i + per_cell] for i in range(0, len(chunks), per_cell)]
    return [
        round(100 * sum(done for _, _, done in cell) / sum(end - start + 1 for start, end, _ in cell))
        for cell in cells
    ]


def _load_chunks(target: Path, size: int, connections: int) -> list[list[int]]:
    """Chunks as [start, end, bytes done], resumed from disk when they match."""
    if part_path(target).exists():
        try:
            state = json.loads(state_path(target).read_text())
            if state["size"] == size:
                return state["chunks"]
        except (OSError, ValueError, KeyError):
            pass
    step = max(_MIN_CHUNK, min(_MAX_CHUNK, size // (connections * 8) or _MIN_CHUNK))
    return [[start, min(start + step, size) - 1, 0] for start in range(0, size, step)]


def _save_state(target: Path, size: int, chunks: list[list[int]]) -> None:
    state_path(target).write_text(json.dumps({"size": size, "chunks": chunks}))


def download(
    url: str,
    target: Path,
    *,
    headers: dict | None = None,
    proxy: str | None = None,
    connections: int = 8,
    limiter: RateLimiter | None = None,
    stop: threading.Event | None = None,
    on_progress: ProgressCallback | None = None,
    cookies: httpx.Cookies | None = None,
    auth: httpx.Auth | None = None,
) -> None:
    """Download url to target. Blocking; raises Stopped or an httpx/OS error."""
    stop = stop or threading.Event()
    headers = {**net.DEFAULT_HEADERS, **(headers or {})}
    limiter = limiter or RateLimiter()

    with net.client(proxy, timeout=_TIMEOUT_SECONDS, cookies=cookies, auth=auth) as client:
        size, ranged, _ = inspect(client, url, headers)
        if target.exists() and size is not None and target.stat().st_size == size:
            return
        target.parent.mkdir(parents=True, exist_ok=True)
        if not ranged or not size:
            _single_stream(client, url, target, headers, size, limiter, stop, on_progress)
            return
        try:
            _ranged(client, url, target, headers, size, connections, limiter, stop, on_progress)
        except httpx.HTTPStatusError as exc:
            if exc.response.status_code != 403:
                raise
            # Some one-off links refuse ranged requests but serve one plain stream.
            state_path(target).unlink(missing_ok=True)
            _single_stream(client, url, target, headers, size, limiter, stop, on_progress)


def _ranged(
    client: httpx.Client,
    url: str,
    target: Path,
    headers: dict,
    size: int,
    connections: int,
    limiter: RateLimiter,
    stop: threading.Event,
    on_progress: ProgressCallback | None,
) -> None:
    chunks = _load_chunks(target, size, connections)
    part = part_path(target)
    with open(part, "ab") as file:
        file.truncate(size)

    progress = _Progress(size, sum(chunk[2] for chunk in chunks), on_progress)
    # Rounds: a server that refuses extra connections makes those give up, and
    # the next round carries on with fewer.
    while pending := [chunk for chunk in chunks if chunk[2] < chunk[1] - chunk[0] + 1]:
        done_before = sum(chunk[2] for chunk in chunks)
        errors = _run_round(client, url, target, size, chunks, pending, headers, connections, limiter, stop, progress)
        if stop.is_set():
            raise Stopped
        if errors:
            if _is_permanent(errors[0]) or sum(chunk[2] for chunk in chunks) == done_before:
                raise errors[0]
            connections = max(1, connections // 2)

    os.replace(part, target)
    state_path(target).unlink(missing_ok=True)


def _is_permanent(exc: BaseException) -> bool:
    if isinstance(exc, httpx.HTTPStatusError):
        return exc.response.status_code in (401, 403, 404, 410)
    return not isinstance(exc, httpx.HTTPError)


def _run_round(
    client: httpx.Client,
    url: str,
    target: Path,
    size: int,
    chunks: list[list[int]],
    pending: list[list[int]],
    headers: dict,
    connections: int,
    limiter: RateLimiter,
    stop: threading.Event,
    progress: _Progress,
) -> list[BaseException]:
    """Work through pending chunks; returns the errors that ended connections,
    permanent ones first."""
    part = part_path(target)
    lock = threading.Lock()
    halt = threading.Event()  # stop requested, or an error no retry can fix
    errors: list[BaseException] = []

    def fetch(file, chunk: list[int]) -> None:
        start, end, done = chunk
        offset = start + done
        request_headers = {**headers, "Range": f"bytes={offset}-{end}", "Accept-Encoding": "identity"}
        with client.stream("GET", url, headers=request_headers) as response:
            response.raise_for_status()
            if response.status_code != 206:
                raise httpx.HTTPError("server stopped honouring range requests")
            file.seek(offset)
            for data in response.iter_bytes(_READ_SIZE):
                if halt.is_set():
                    return
                data = data[: end + 1 - (start + chunk[2])]
                view = memoryview(data)
                while view:
                    view = view[file.write(view) :]
                chunk[2] += len(data)
                limiter.wait(len(data), halt)
        if chunk[2] == done:
            raise httpx.HTTPError("server returned an empty response")

    def worker() -> None:
        try:
            with open(part, "r+b", buffering=0) as file:
                while not halt.is_set():
                    with lock:
                        if not pending:
                            return
                        chunk = pending.pop(0)
                    failures = 0
                    while chunk[2] < chunk[1] - chunk[0] + 1 and not halt.is_set():
                        before = chunk[2]
                        try:
                            fetch(file, chunk)
                        except httpx.HTTPError as exc:
                            failures = 0 if chunk[2] > before else failures + 1
                            if _is_permanent(exc) or failures >= _CHUNK_ATTEMPTS:
                                raise
                            halt.wait(min(2**failures, 15))
        except BaseException as exc:
            if _is_permanent(exc):
                errors.insert(0, exc)
                halt.set()
            else:
                errors.append(exc)

    threads = [threading.Thread(target=worker, daemon=True) for _ in range(max(1, min(connections, len(pending))))]
    for thread in threads:
        thread.start()

    last_save = time.monotonic()
    while any(thread.is_alive() for thread in threads):
        if stop.wait(0.3):
            halt.set()
            for thread in threads:
                thread.join()
            break
        progress.report(
            sum(chunk[2] for chunk in chunks),
            connections=sum(thread.is_alive() for thread in threads),
            map=_file_map(chunks),
        )
        if time.monotonic() - last_save > 1:
            _save_state(target, size, chunks)
            last_save = time.monotonic()

    _save_state(target, size, chunks)
    return errors


def _single_stream(
    client: httpx.Client,
    url: str,
    target: Path,
    headers: dict,
    size: int | None,
    limiter: RateLimiter,
    stop: threading.Event,
    on_progress: ProgressCallback | None,
) -> None:
    """For servers without range support: one connection, no resume."""
    part = part_path(target)
    progress = _Progress(size, 0, on_progress)
    done = 0
    last_report = 0.0
    with client.stream("GET", url, headers={**headers, "Accept-Encoding": "identity"}) as response:
        response.raise_for_status()
        with open(part, "wb") as file:
            for data in response.iter_bytes(_READ_SIZE):
                if stop.is_set():
                    raise Stopped
                file.write(data)
                done += len(data)
                limiter.wait(len(data), stop)
                if time.monotonic() - last_report > 0.3:
                    progress.report(done, connections=1)
                    last_report = time.monotonic()
    if size is not None and done < size:
        raise httpx.HTTPError(f"connection closed after {done} of {size} bytes")
    os.replace(part, target)
