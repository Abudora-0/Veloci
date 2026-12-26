"""Sidecar entrypoint: newline-delimited JSON over stdin/stdout.

This is what a GUI shell (or a human, for testing) drives.

Architecture note (the reason this isn't just "handle a command, maybe
create_task() some background work"): on this machine, a Windows
ProactorEventLoop, asyncio.create_subprocess_exec() can hang forever --
the subprocess actually launches (confirmed via Task Manager) but asyncio's
own "child exited" notification never fires, so `await proc.wait()` /
`communicate()` never returns. Two distinct triggers were found by
elimination, and both are avoided below:

1. Wrapping the subprocess-creating coroutine in a *freshly created* task
   (asyncio.create_task(), or an inner asyncio.gather() that implicitly
   wraps its arguments in new tasks) *after* the loop is already running.
   Coroutines that were already one of the arguments to the single
   *top-level* asyncio.gather() in main() don't trigger this.
2. A hand-rolled background thread blocked in a synchronous, blocking read
   of the process's own inherited stdin pipe (e.g. `for line in sys.stdin`),
   handing lines back via `loop.call_soon_threadsafe()`, running
   concurrently with subprocess creation -- reproduced with a minimal repro
   (thread genuinely blocked reading a real, unwritten pipe handle, exactly
   Tauri's Stdio::piped() setup) even with no task nesting at all; a thread
   that isn't touching real pipe I/O (e.g. plain time.sleep) does NOT
   trigger it. `loop.connect_read_pipe()` isn't a fix either -- it needs an
   overlapped-capable handle, and subprocess.PIPE/Stdio::piped() are plain
   anonymous pipes, so registering one fails outright ("the handle is
   invalid"). What does work: reading stdin via loop.run_in_executor() one
   readline() at a time, the same mechanism handle_add_listing already uses
   for its (also blocking) crawl -- see dispatch_loop below.

That's why downloads and metadata probing are both structured as *persistent
worker loops*, started once alongside the dispatch loop via a single
top-level asyncio.gather() in main(), and fed via asyncio.Queue -- rather
than spawning a fresh task per request. This also happens to fix a real
UX bug: the previous per-request-blocking design meant "pause"/"cancel"
commands couldn't be processed while a bulk download was running, since the
main loop was itself blocked awaiting that download's completion.

Commands in (stdin, one JSON object per line):
  {"cmd": "set_config", "concurrency": 4, "connections": 8, "rate_limit": 2.5, "convert": false,
      "proxy_url": "socks5://127.0.0.1:40000", "proxy_mode": "off" | "pages" | "all"}
  {"cmd": "add_listing", "url": "..."}
  {"cmd": "analyze", "url": "..."}                     # one video or any file
  {"cmd": "download", "urls": ["..."], "dest_dir": "...", "quality": "best"}
  {"cmd": "add", "urls": ["..."], "dest_dir"?, "quality"?}  # list without starting
  {"cmd": "pause"}                                     # everything
  {"cmd": "pause", "urls": ["..."]}
  {"cmd": "cancel", "urls": ["..."]}
  {"cmd": "remove", "urls": ["..."], "forget": false}  # forget also drops history
  {"cmd": "preview", "urls": ["..."]}                  # images for finished files
  {"cmd": "move", "url": "...", "where": "first"}       # in the queue: first, up or down
  {"cmd": "relink", "url": "...", "new_url": "..."}     # a fresh address for the same file
  {"cmd": "list_videos"}
  {"cmd": "test_proxy"}
  {"cmd": "update_ytdlp"}                              # also checked once a day

"analyze", "add" and "download" take an optional "hints" object from the browser
extension, {url: {"referer", "user_agent", "title", "filename", "cookies"}}.

`quality` is "best", "2160p", "1440p", "1080p", "720p", "480p", "360p",
"worst" or "audio". The closest quality the site offers is downloaded; `convert` in
set_config re-encodes locally when it has nothing that small. The folder and
quality given to "add" stay with the link until it is downloaded.

Events out (stdout, one JSON object per line):
  {"event": "ready", "ffmpeg": true}
  {"event": "crawled_urls", "listing_url": "...", "found": N, "added": N, "videos": [record]}
  {"event": "video_list", "videos": [record]}
  {"event": "metadata", "url", "title", "duration", "filesize", "thumbnail"}
  {"event": "analyzed", "url", "kind": "video" | "file", "title", "duration", "thumbnail",
      "filesize", "qualities": [{"height", "filesize"}], "status"}
  {"event": "analyze_failed", "url", "error"}
  {"event": "download_started", "url"}
  {"event": "queue", "urls"}  # waiting downloads, next one first
  {"event": "moved", "url", "rank", "of"}
  {"event": "relinked", "url", "new_url", "video": record}
  {"event": "relink_failed", "url", "error"}
  {"event": "progress", "url", "percent", "speed", "eta", "downloaded", "total",
      "connections"?, "map"?}  # map: percent done of each stretch of the file
  {"event": "preview", "url", "path"}
  {"event": "download_done", "url", "dest_path"}
  {"event": "download_failed", "url", "error"}  # first line is meant for people
  {"event": "cancelled" | "video_paused", "url"}
  {"event": "removed", "urls"}
  {"event": "paused"}
  {"event": "queue_finished", "done": N, "failed": N}
  {"event": "proxy_test", "ok": true, "message": "..."}
  {"event": "ytdlp", "status": "checking" | "current" | "updated" | "failed", "version", "message"}
  {"event": "error", "message", "listing_url"?}  # listing_url only for a failed scan

A record is {"url", "status", "dest_path", "error", "title", "duration",
"filesize", "thumbnail", "quality", "dest_dir", "added_at", "preview"}. "preview"
is a local image, "thumbnail" the site's own address for one.

"pause" and "cancel" stop a download the same way; pause keeps the partial
file so it resumes, cancel deletes it.
"""

from __future__ import annotations

import asyncio
import ctypes
import json
import msvcrt
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from ctypes import wintypes
from dataclasses import replace
from pathlib import Path
from urllib.parse import urlparse

from veloci_engine.core import downloader, net, previews, queue_db, resolver, segmented, updater
from veloci_engine.core.crawler import crawl_listing
from veloci_engine.core.errors import explain, looks_blocked
from veloci_engine.core.hints import NONE as NO_HINTS
from veloci_engine.core.hints import Hints, covers
from veloci_engine.core.interpreter import YTDLP_PASSTHROUGH_FLAG
from veloci_engine.core.probe import ProbeResult, probe_many
from veloci_engine.core.process import kill_process_tree
from veloci_engine.core.queue_db import QueueDB

DEFAULT_DB_PATH = Path.home() / ".veloci" / "queue.sqlite3"

# Fixed pool size; actual concurrency is gated dynamically via
# Engine._concurrency_limit rather than by changing how many workers exist
# (workers must all be started once at program start -- see module docstring).
MAX_DOWNLOAD_WORKERS = 16

# How long an idle worker waits before rechecking the queue and the gate.
_POLL_INTERVAL_SECONDS = 0.2

# Waits before automatically retrying a timeout or a busy server.
_RETRY_DELAYS_SECONDS = (3.0, 10.0)


class ActiveDownload:
    """State for a job a worker has picked up, including before and between
    its subprocesses, so a pause or cancel can never slip through a gap."""

    def __init__(self) -> None:
        self.process: asyncio.subprocess.Process | None = None
        self.stop: str | None = None  # "paused" or "cancelled"
        self.event = threading.Event()  # the same request, for download threads
        self.target: Path | None = None

    def attach(self, process: asyncio.subprocess.Process) -> None:
        self.process = process
        if self.stop:
            kill_process_tree(process)

    def request_stop(self, reason: str) -> None:
        self.stop = reason
        self.event.set()
        if self.process is not None:
            kill_process_tree(self.process)


class Engine:
    def __init__(self, db_path: Path = DEFAULT_DB_PATH) -> None:
        self.db = QueueDB(db_path)
        self._concurrency = 4
        self._options = downloader.Options()
        # Waiting jobs in order, one per url: url -> (dest_dir, quality)
        self._pending: dict[str, tuple[Path, str]] = {}
        self._active: dict[str, ActiveDownload] = {}
        self._scan_jobs: asyncio.Queue[str] = asyncio.Queue()
        self._analyzing: set[asyncio.Task] = set()
        self._looking: set[str] = set()  # links the Add window is still waiting on
        self._unblocked: dict[str, str] = {}  # host -> the proxy that got through to it
        self._probe_jobs: asyncio.Queue[list[str]] = asyncio.Queue()
        # Downloads block a thread for their whole length, so they get their
        # own pool; sharing the default one would starve the stdin poller.
        self._transfers = ThreadPoolExecutor(MAX_DOWNLOAD_WORKERS, thread_name_prefix="download")
        self._batch_done = 0
        self._batch_failed = 0
        # What analyze found, saved to the row once it's actually downloaded.
        self._analyzed: dict[str, tuple] = {}
        # What the browser told us about a link; cookies never reach the database.
        self._hints: dict[str, Hints] = {}
        self._update_jobs: asyncio.Queue[bool] = asyncio.Queue()  # True: asked for
        self._update_checked = False
        self._limiter = segmented.RateLimiter()  # one limit for everything running
        self._logins: list[tuple[str, str, str]] = []  # (site, user, password), memory only
        # (url, what to make the preview from, video length)
        self._preview_jobs: asyncio.Queue[tuple[str, str | Path, float | None]] = asyncio.Queue()

    def emit(self, event: dict) -> None:
        sys.stdout.write(json.dumps(event) + "\n")
        sys.stdout.flush()

    def _records(self, records: list[queue_db.VideoRecord]) -> list[dict]:
        return [{**r.as_dict(), "preview": previews.existing(r.url)} for r in records]

    # ---- commands -----------------------------------------------------

    def handle_set_config(self, command: dict) -> None:
        self._concurrency = max(1, min(int(command.get("concurrency") or 4), MAX_DOWNLOAD_WORKERS))
        # In MB/s; running downloads follow a change straight away.
        self._limiter.rate = float(command.get("rate_limit") or 0) * 1024 * 1024 or None
        self._logins = [(l["site"], l["user"], l["password"]) for l in command.get("logins") or []]
        self._options = downloader.Options(
            connections=max(1, min(int(command.get("connections") or 8), 32)),
            limiter=self._limiter,
            sharing=lambda: len(self._active),
            convert=bool(command.get("convert")),
            network=net.Network(command.get("proxy_url") or None, command.get("proxy_mode") or net.OFF),
            sort_folders=bool(command.get("sort_folders")),
        )
        # The first config is the earliest moment the proxy is known.
        if not self._update_checked:
            self._update_checked = True
            self._update_jobs.put_nowait(False)

    def _network_for(self, url: str) -> net.Network:
        if proxy := self._unblocked.get(urlparse(url).hostname or ""):
            return net.Network(proxy, net.PAGES)
        return self._options.network

    def _unblock(self, url: str, error: str) -> bool:
        """Automatic mode: whether to try again, this time through a proxy."""
        network = self._options.network
        host = urlparse(url).hostname or ""
        if network.mode != net.AUTO or not looks_blocked(error):
            return False
        # That proxy no longer gets through: go direct next time and look again.
        if self._unblocked.pop(host, None):
            return False
        found = (network.proxy_url, "your proxy") if network.proxy_url else net.find_local_proxy()
        if not found:
            return False
        self._unblocked[host], name = found
        self.emit({"event": "unblocked", "url": url, "through": name})
        return True

    def _hints_for(self, url: str) -> Hints:
        """What the browser said about a link, and any sign-in saved for its site."""
        hints = self._hints.get(url, NO_HINTS)
        host = urlparse(url).hostname or ""
        login = next((login for login in self._logins if covers(login[0], host)), None)
        return replace(hints, login=login) if login else hints

    def _remember_hints(self, hints: dict | None) -> None:
        for url, data in (hints or {}).items():
            self._hints[url] = Hints.from_message(data)

    def _enqueue(self, urls: list[str]) -> dict[str, queue_db.VideoRecord]:
        """Make sure the urls are listed, with whatever is already known of them."""
        self.db.enqueue(urls)
        for url in urls:
            if url in self._analyzed:
                self.db.set_metadata(url, *self._analyzed.pop(url))
            elif filename := self._hints.get(url, NO_HINTS).filename:
                self.db.set_metadata(url, Path(filename).name, None)
        return self.db.get_records(urls)

    def handle_download(self, urls: list[str], dest_dir: str, quality: str) -> None:
        urls = [url for url in urls if url not in self._active]
        records = self._enqueue(urls)
        for url in urls:
            record = records[url]
            job = (Path(dest_dir), quality)
            # A paused download has to resume the same file, and "download later"
            # already asked for the folder and quality.
            if record.status in (queue_db.PAUSED, queue_db.QUEUED) and record.dest_dir and record.quality:
                job = (Path(record.dest_dir), record.quality)
            self._pending.setdefault(url, job)
        self._emit_queue()

    def handle_add(self, urls: list[str], dest_dir: str | None, quality: str | None) -> None:
        """List links without starting them."""
        urls = [url for url in dict.fromkeys(urls) if url not in self._active]
        records = self._enqueue(urls)
        if dest_dir and quality:
            for url, record in records.items():
                if (record.dest_dir, record.quality) != (dest_dir, quality):
                    self._discard_partial(record)
                self.db.set_choices(url, dest_dir, quality)
                self.db.set_status(url, queue_db.QUEUED)
            records = self.db.get_records(urls)
        self.emit({"event": "video_list", "videos": self._records([records[u] for u in urls])})
        # A lookup already running will fill its row in when it finishes.
        if unknown := [u for u in urls if records[u].title is None and u not in self._looking]:
            self._probe_jobs.put_nowait(unknown)

    def handle_move(self, url: str, where: str) -> None:
        line = self.db.in_queue_order(list(self._pending))
        if url not in line:
            return
        here = line.index(url)
        there = {"first": 0, "up": here - 1, "down": here + 1}[where]
        line.insert(max(0, there), line.pop(here))
        self.db.set_queue_order(line)
        self.emit({"event": "moved", "url": url, "rank": line.index(url) + 1, "of": len(line)})
        self._emit_queue()

    def _emit_queue(self) -> None:
        """The order the waiting downloads will start in."""
        line = self.db.in_queue_order(list(self._pending))
        self.emit({"event": "queue", "urls": [url for url in line if url in self._pending]})

    def handle_relink(self, url: str, new_url: str, hints: dict | None) -> None:
        """A fresh address for a download whose old one stopped working."""
        record = self.db.get(url)
        problem = None
        if record is None or url in self._active or url in self._pending:
            problem = "Pause the download first."
        elif self.db.get(new_url):
            problem = "That link is already in your list."
        if problem:
            self.emit({"event": "relink_failed", "url": url, "error": problem})
            return
        self.db.change_url(url, new_url)
        previews.move(url, new_url)
        self._hints.pop(url, None)
        self._remember_hints(hints)
        video = self._records([self.db.get(new_url)])[0]
        self.emit({"event": "relinked", "url": url, "new_url": new_url, "video": video})

    def handle_preview(self, urls: list[str]) -> None:
        for record in self.db.get_records(urls).values():
            if record.status == queue_db.DONE and record.dest_path:
                self._preview_jobs.put_nowait((record.url, Path(record.dest_path), record.duration))

    def handle_pause(self, urls: list[str] | None) -> None:
        if urls is None:
            # Waiting jobs are dropped (still "queued" in the db); running ones
            # stay resumable.
            self._pending.clear()
            self._batch_done = self._batch_failed = 0
            for download in self._active.values():
                download.request_stop("paused")
            self.emit({"event": "paused"})
            return
        for url in urls:
            self._stop_one(url, "paused")
        self._emit_queue()

    def handle_cancel(self, urls: list[str]) -> None:
        for url in urls:
            self._stop_one(url, "cancelled")
        self._emit_queue()

    def _stop_one(self, url: str, reason: str) -> None:
        download = self._active.get(url)
        if download is not None:
            download.request_stop(reason)
            return
        was_pending = self._pending.pop(url, None) is not None
        record = self.db.get(url)
        if record is None:
            return
        if reason == "paused" and was_pending:
            self.db.set_status(url, queue_db.PAUSED)
            self.emit({"event": "video_paused", "url": url})
        elif reason == "cancelled" and (was_pending or record.status == queue_db.PAUSED):
            self._discard_partial(record)
            self.db.set_status(url, queue_db.CANCELLED)
            self.emit({"event": "cancelled", "url": url})
        self._finish_batch_if_idle()

    def _discard_partial(self, record: queue_db.VideoRecord) -> None:
        if record.dest_path and record.status != queue_db.DONE:
            downloader.remove_partial_files(Path(record.dest_path))

    def handle_remove(self, urls: list[str], forget: bool) -> None:
        urls = [url for url in urls if url not in self._active]
        for url in urls:
            self._pending.pop(url, None)
        for record in self.db.get_records(urls).values():
            self._discard_partial(record)
            previews.remove(record.url)
        if forget:
            self.db.forget(urls)
        else:
            self.db.hide(urls)
        self.emit({"event": "removed", "urls": urls})
        self._finish_batch_if_idle()

    def handle_list_videos(self) -> None:
        self.emit({"event": "ready", "ffmpeg": downloader.ffmpeg_available()})
        self.emit({"event": "video_list", "videos": self._records(self.db.list_all())})

    async def dispatch(self, command: dict) -> None:
        cmd = command.get("cmd")
        if cmd == "set_config":
            self.handle_set_config(command)
        elif cmd == "add_listing":
            await self._scan_jobs.put(command["url"])
        elif cmd in ("analyze", "test_proxy"):
            self._remember_hints(command.get("hints"))
            # Its own task, so a slow site doesn't hold up the next link.
            job = self.analyze(command["url"]) if cmd == "analyze" else self._test_proxy()
            task = asyncio.create_task(job)
            self._analyzing.add(task)
            task.add_done_callback(self._analyzing.discard)
        elif cmd == "download":
            self._remember_hints(command.get("hints"))
            self.handle_download(
                command["urls"], command.get("dest_dir") or str(Path.cwd()), command.get("quality") or "best"
            )
        elif cmd == "add":
            self._remember_hints(command.get("hints"))
            self.handle_add(command["urls"], command.get("dest_dir"), command.get("quality"))
        elif cmd == "move":
            self.handle_move(command["url"], command["where"])
        elif cmd == "relink":
            self.handle_relink(command["url"], command["new_url"], command.get("hints"))
        elif cmd == "preview":
            self.handle_preview(command["urls"])
        elif cmd == "pause":
            self.handle_pause(command.get("urls"))
        elif cmd == "cancel":
            self.handle_cancel(command["urls"])
        elif cmd == "remove":
            self.handle_remove(command["urls"], bool(command.get("forget")))
        elif cmd == "list_videos":
            self.handle_list_videos()
        elif cmd == "update_ytdlp":
            await self._update_jobs.put(True)
        else:
            self.emit({"event": "error", "message": f"unknown command: {cmd!r}"})

    # ---- persistent workers (started once in main(), see module docstring) -----

    async def scan_worker(self) -> None:
        # Its own worker so a slow crawl doesn't hold up pause/cancel commands.
        while True:
            url = await self._scan_jobs.get()
            try:
                await self._scan_listing(url)
            except Exception as exc:
                self.emit({"event": "error", "message": explain(str(exc))[0], "listing_url": url})

    async def _scan_listing(self, url: str) -> None:
        proxy = self._options.network.page_proxy
        urls = await asyncio.get_running_loop().run_in_executor(
            None, lambda: list(crawl_listing(url, proxy=proxy))
        )
        added = self.db.enqueue(urls)
        # Records carry what earlier sessions learned, so a finished video
        # shows as done instead of queueing again.
        records = self.db.get_records(urls)
        self.emit(
            {
                "event": "crawled_urls",
                "listing_url": url,
                "found": len(urls),
                "added": added,
                "videos": self._records([records[u] for u in urls]),
            }
        )
        unknown = [u for u in urls if records[u].title is None]
        if unknown:
            await self._probe_jobs.put(unknown)

    async def analyze(self, url: str) -> None:
        self._looking.add(url)
        try:
            while True:
                try:
                    media = await resolver.look_up(
                        url, proxy=self._network_for(url).page_proxy, hints=self._hints_for(url)
                    )
                    break
                except Exception as exc:
                    if not self._unblock(url, str(exc)):
                        raise
            choice = resolver.choose(media, "best")
        except Exception as exc:
            self.emit({"event": "analyze_failed", "url": url, "error": explain(str(exc))[0]})
            return
        finally:
            self._looking.discard(url)
        record = self.db.get(url)
        found = (media.title, media.duration, choice.filesize, media.thumbnail)
        self._analyzed[url] = found
        # "Download" was pressed while this was still running.
        if record and record.title is None:
            self.db.set_metadata(url, *found)
            fields = dict(zip(("title", "duration", "filesize", "thumbnail"), found))
            self.emit({"event": "metadata", "url": url, **fields})
        self.emit(
            {
                "event": "analyzed",
                "url": url,
                "kind": media.kind,
                "title": media.title,
                "duration": media.duration,
                "thumbnail": media.thumbnail,
                "filesize": choice.filesize,
                "qualities": media.qualities(),
                "count": len(media.formats) if media.kind == resolver.GALLERY else 1,
                "status": record.status if record else None,
            }
        )

    async def _test_proxy(self) -> None:
        proxy, name = self._options.network.proxy_url, "Proxy"
        if not proxy and (found := net.find_local_proxy()):
            proxy, name = found

        def check() -> str:
            started = time.monotonic()
            with net.client(proxy, timeout=10.0) as client:
                client.get("https://example.com").raise_for_status()
            return f"{name} works ({(time.monotonic() - started) * 1000:.0f} ms)."

        if not proxy:
            message = "No proxy program is running on this PC, and no address is entered."
            self.emit({"event": "proxy_test", "ok": False, "message": message})
            return
        try:
            message = await asyncio.get_running_loop().run_in_executor(None, check)
            self.emit({"event": "proxy_test", "ok": True, "message": message})
        except Exception as exc:
            reason = str(exc) or type(exc).__name__
            if "socksio" not in reason:
                reason = f"No connection through this proxy. Is it running, and are the address and port right?\n{reason}"
            self.emit({"event": "proxy_test", "ok": False, "message": reason})

    async def update_worker(self) -> None:
        loop = asyncio.get_running_loop()
        while True:
            asked = await self._update_jobs.get()

            def report(status: str, message: str = "") -> None:
                self.emit(
                    {"event": "ytdlp", "status": status, "version": updater.current_version(), "message": message}
                )

            if not asked and not updater.due():
                report("current")
                continue
            report("checking")
            try:
                version = await loop.run_in_executor(None, updater.update, self._options.network.page_proxy)
                report("updated" if version else "current")
            except Exception as exc:
                report("failed", explain(str(exc) or type(exc).__name__)[0])

    async def probe_worker(self) -> None:
        while True:
            urls = await self._probe_jobs.get()

            def on_result(result: ProbeResult) -> None:
                if result.error is not None:
                    return
                self.db.set_metadata(
                    result.url, result.title, result.duration, result.filesize, result.thumbnail
                )
                self.emit(
                    {
                        "event": "metadata",
                        "url": result.url,
                        "title": result.title,
                        "duration": result.duration,
                        "filesize": result.filesize,
                        "thumbnail": result.thumbnail,
                    }
                )

            try:
                await probe_many(
                    urls,
                    proxy=self._options.network.page_proxy,
                    on_result=on_result,
                    hints={url: self._hints_for(url) for url in urls},
                )
            except Exception as exc:
                # Every worker shares main()'s single gather(), so an uncaught
                # exception here would take the whole engine down.
                self.emit({"event": "error", "message": f"probe batch failed: {exc}"})

    async def preview_worker(self) -> None:
        loop = asyncio.get_running_loop()
        while True:
            url, source, duration = await self._preview_jobs.get()
            if isinstance(source, Path):
                make = lambda: previews.from_file(source, url, duration)
            else:
                proxy = self._options.network.page_proxy
                make = lambda: previews.from_web(source, url, proxy=proxy)
            try:
                if path := await loop.run_in_executor(None, make):
                    self.emit({"event": "preview", "url": url, "path": path})
            except Exception as exc:
                print(f"preview failed for {url}: {exc}", file=sys.stderr)

    async def download_worker(self) -> None:
        while True:
            if not self._pending or len(self._active) >= self._concurrency:
                await asyncio.sleep(_POLL_INTERVAL_SECONDS)
                continue

            url = next(url for url in self.db.in_queue_order(list(self._pending)) if url in self._pending)
            dest_dir, quality = self._pending.pop(url)
            download = self._active[url] = ActiveDownload()
            self._emit_queue()
            try:
                await self._run_and_record(url, dest_dir, quality, download)
            except Exception as exc:
                self._record_failure(url, f"internal error: {exc}")
            finally:
                del self._active[url]
                self._finish_batch_if_idle()

    def _finish_batch_if_idle(self) -> None:
        # Pauses and cancels aren't counted, so a fully paused queue stays quiet.
        if self._pending or self._active or not (self._batch_done or self._batch_failed):
            return
        self.emit({"event": "queue_finished", "done": self._batch_done, "failed": self._batch_failed})
        self._batch_done = self._batch_failed = 0

    def _record_failure(self, url: str, raw: str) -> None:
        message, _ = explain(raw)
        error = f"{message}\n\n{raw}"
        self._batch_failed += 1
        self.db.set_status(url, queue_db.FAILED, error=error)
        self.emit({"event": "download_failed", "url": url, "error": error})

    async def _run_and_record(self, url: str, dest_dir: Path, quality: str, download: ActiveDownload) -> None:
        self.db.set_status(url, queue_db.DOWNLOADING)
        self.db.set_choices(url, str(dest_dir), quality)
        self.emit({"event": "download_started", "url": url})
        record = self.db.get(url)

        # A plain video file has no thumbnail, but its first piece shows what it is.
        peeked = False

        def on_progress(u: str, fields: dict) -> None:
            nonlocal peeked
            self.emit({"event": "progress", "url": u, **fields})
            if not peeked and download.target and (fields.get("map") or [0])[0] == 100:
                peeked = True
                if not previews.existing(url):
                    self._preview_jobs.put_nowait((url, segmented.part_path(download.target), None))

        def on_media(media: resolver.Media, choice: resolver.Choice) -> None:
            title = None if record and record.title else media.title
            self.db.set_metadata(url, title, media.duration, choice.filesize, media.thumbnail)
            known = self.db.get(url)
            if known:
                fields = ("title", "duration", "filesize", "thumbnail")
                self.emit({"event": "metadata", "url": url, **{f: getattr(known, f) for f in fields}})
            if media.thumbnail and not previews.existing(url):
                self._preview_jobs.put_nowait((url, media.thumbnail, None))

        def on_target(target: Path) -> None:
            download.target = target
            self.db.set_target(url, str(target))

        options = downloader.Options(
            **{**vars(self._options), "quality": quality, "hints": self._hints_for(url)}
        )
        delays = list(_RETRY_DELAYS_SECONDS)
        while True:
            options.network = self._network_for(url)
            result = await downloader.download_one(
                url,
                dest_dir,
                options,
                title=record.title if record else None,
                executor=self._transfers,
                stop=download.event,
                on_progress=on_progress,
                on_process_started=download.attach,
                on_target=on_target,
                on_media=on_media,
                resume=Path(record.dest_path) if record and record.dest_path else None,
            )
            if result.success or download.stop:
                break
            if self._unblock(url, result.error or ""):
                continue
            if not delays or not explain(result.error or "")[1]:
                break
            delay = delays.pop(0)
            # Partial files are kept, so a retry carries on where it left off.
            for _ in range(int(delay / _POLL_INTERVAL_SECONDS)):
                if download.stop:
                    break
                await asyncio.sleep(_POLL_INTERVAL_SECONDS)
            if download.stop:
                break

        if download.stop == "paused":
            self.db.set_status(url, queue_db.PAUSED)
            self.emit({"event": "video_paused", "url": url})
        elif download.stop == "cancelled":
            if download.target is not None:
                downloader.remove_partial_files(download.target)
            self.db.set_status(url, queue_db.CANCELLED)
            self.emit({"event": "cancelled", "url": url})
        elif result.success:
            self._batch_done += 1
            self.db.set_status(url, queue_db.DONE)
            self.db.set_target(url, result.dest_path or "")
            self.emit({"event": "download_done", "url": url, "dest_path": result.dest_path})
            known = self.db.get(url)
            if result.dest_path and known and not known.thumbnail:
                self._preview_jobs.put_nowait((url, Path(result.dest_path), known.duration))
        else:
            self._record_failure(url, result.error or "unknown error")


_kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
_PeekNamedPipe = _kernel32.PeekNamedPipe
_PeekNamedPipe.argtypes = [
    wintypes.HANDLE,
    ctypes.c_void_p,
    wintypes.DWORD,
    ctypes.POINTER(wintypes.DWORD),
    ctypes.POINTER(wintypes.DWORD),
    ctypes.POINTER(wintypes.DWORD),
]
_PeekNamedPipe.restype = wintypes.BOOL


def _stdin_bytes_available() -> int | None:
    """Bytes currently sitting in stdin's pipe buffer, or None if the pipe is
    closed (EOF). A plain, fast, always-returns-immediately native call --
    see dispatch_loop for why that matters."""
    handle = msvcrt.get_osfhandle(sys.stdin.fileno())
    available = wintypes.DWORD(0)
    ok = _PeekNamedPipe(handle, None, 0, None, ctypes.byref(available), None)
    if not ok:
        return None
    return available.value


async def dispatch_loop(engine: Engine) -> None:
    # Reading stdin via a blocking call -- whether a hand-rolled background
    # thread with `for line in sys.stdin` + `loop.call_soon_threadsafe(...)`,
    # or `loop.run_in_executor(None, sys.stdin.readline)` -- reliably made
    # asyncio.create_subprocess_exec() elsewhere on this loop hang forever on
    # Windows, confirmed by elimination against a minimal repro: whatever
    # thread ends up genuinely blocked inside the OS read on the real
    # inherited stdin pipe (exactly Tauri's Stdio::piped() setup), for as
    # long as that read is outstanding, a concurrent subprocess creation's
    # "child exited" notification gets lost. A thread not doing real pipe
    # I/O (e.g. plain time.sleep) doesn't trigger it, so it's the duration
    # of the outstanding blocking read that matters, not the mechanism.
    #
    # loop.connect_read_pipe() -- the "proper" asyncio-native fix -- doesn't
    # work here either: it needs an overlapped-capable handle, and
    # subprocess.PIPE/Stdio::piped() both create plain anonymous pipes, so
    # registering one with its IOCP fails outright ("the handle is
    # invalid").
    #
    # What actually works: never let a read sit blocked for long. Poll
    # PeekNamedPipe (a native call that always returns immediately, whether
    # or not data is waiting) to check for data, and only call the real,
    # blocking os.read() once PeekNamedPipe says bytes are already sitting
    # in the buffer -- so that read also returns immediately instead of
    # actually blocking.
    loop = asyncio.get_running_loop()
    buffer = b""
    while True:
        available = await loop.run_in_executor(None, _stdin_bytes_available)
        if available is None:
            break
        if available == 0:
            await asyncio.sleep(0.05)
            continue

        chunk = await loop.run_in_executor(None, os.read, sys.stdin.fileno(), available)
        if not chunk:
            break
        buffer += chunk

        while b"\n" in buffer:
            raw_line, buffer = buffer.split(b"\n", 1)
            line = raw_line.decode(errors="replace").strip()
            if not line:
                continue
            try:
                command = json.loads(line)
            except json.JSONDecodeError as exc:
                engine.emit({"event": "error", "message": f"invalid JSON: {exc}"})
                continue
            try:
                await engine.dispatch(command)
            except Exception as exc:
                # dispatch_loop shares main()'s single top-level
                # asyncio.gather() with every download/probe worker -- a bug
                # in handling one command must not propagate out of this
                # loop, since that would silently end command processing
                # (and, via gather(), every worker) for the rest of the
                # process's life rather than just failing this one request.
                engine.emit({"event": "error", "message": f"command failed: {exc}"})

    # stdin closed, so the app is gone. Pause (which stops yt-dlp) and exit:
    # the workers would otherwise wait forever.
    try:
        await engine.dispatch({"cmd": "pause"})
    finally:
        os._exit(0)


async def main() -> None:
    engine = Engine()
    download_workers = [engine.download_worker() for _ in range(MAX_DOWNLOAD_WORKERS)]
    await asyncio.gather(
        dispatch_loop(engine),
        engine.scan_worker(),
        engine.probe_worker(),
        engine.update_worker(),
        engine.preview_worker(),
        engine.preview_worker(),
        *download_workers,
    )


if __name__ == "__main__":
    net.prefer_ipv4()
    # A frozen build has no separate python.exe/yt-dlp.exe to hand work off
    # to -- yt_dlp is already one of this package's own dependencies, so
    # interpreter.py's yt_dlp_command() has downloader.py/probe.py re-invoke
    # this exact executable with this sentinel flag instead. Checked first
    # and unconditionally: this must never fall through into starting the
    # engine (stdin dispatch loop, download/probe workers), since argv here
    # is a yt-dlp command line, not a JSON-over-stdio session.
    if len(sys.argv) > 1 and sys.argv[1] == YTDLP_PASSTHROUGH_FLAG:
        import yt_dlp

        sys.exit(yt_dlp.main(sys.argv[2:]))
    asyncio.run(main())
