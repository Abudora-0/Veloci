"""SQLite-backed download queue and history: dedupe and resume across runs."""

from __future__ import annotations

import sqlite3
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Iterator

QUEUED = "queued"
DOWNLOADING = "downloading"
DONE = "done"
FAILED = "failed"
CANCELLED = "cancelled"
PAUSED = "paused"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS videos (
    url TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'queued',
    dest_path TEXT,
    error TEXT,
    title TEXT,
    duration REAL,
    added_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
"""

# Columns added after the first release; existing databases are migrated on open.
_MIGRATED_COLUMNS = {
    "title": "TEXT",
    "duration": "REAL",
    "filesize": "INTEGER",
    "thumbnail": "TEXT",
    "quality": "TEXT",
    "dest_dir": "TEXT",
    "hidden": "INTEGER NOT NULL DEFAULT 0",  # removed from the list, history kept
    "position": "INTEGER",  # set once the queue is reordered; until then, order of adding
}

_QUEUE_ORDER = "COALESCE(position, rowid)"


@dataclass
class VideoRecord:
    url: str
    status: str
    dest_path: str | None
    error: str | None
    title: str | None = None
    duration: float | None = None
    filesize: int | None = None
    thumbnail: str | None = None
    quality: str | None = None
    dest_dir: str | None = None
    added_at: str | None = None

    def as_dict(self) -> dict:
        return asdict(self)


class QueueDB:
    def __init__(self, db_path: Path) -> None:
        db_path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute(_SCHEMA)
        self._migrate()
        # Anything still "downloading" was cut off by a crash or a forced
        # close; paused is resumable and honest.
        self._conn.execute("UPDATE videos SET status = ? WHERE status = ?", (PAUSED, DOWNLOADING))
        self._conn.commit()

    def _migrate(self) -> None:
        existing = {row["name"] for row in self._conn.execute("PRAGMA table_info(videos)")}
        for column, sql_type in _MIGRATED_COLUMNS.items():
            if column not in existing:
                self._conn.execute(f"ALTER TABLE videos ADD COLUMN {column} {sql_type}")

    def close(self) -> None:
        self._conn.close()

    def enqueue(self, urls: list[str]) -> int:
        """Add new urls as queued and un-hide known ones. Returns count added."""
        with self._transaction() as conn:
            before = conn.total_changes
            conn.executemany(
                "INSERT OR IGNORE INTO videos (url, status) VALUES (?, ?)",
                [(url, QUEUED) for url in urls],
            )
            added = conn.total_changes - before
            conn.executemany("UPDATE videos SET hidden = 0 WHERE url = ?", [(url,) for url in urls])
            return added

    def set_status(self, url: str, status: str, *, error: str | None = None) -> None:
        with self._transaction() as conn:
            conn.execute(
                "UPDATE videos SET status = ?, error = ?, updated_at = datetime('now') WHERE url = ?",
                (status, error, url),
            )

    def set_target(self, url: str, dest_path: str) -> None:
        with self._transaction() as conn:
            conn.execute("UPDATE videos SET dest_path = ? WHERE url = ?", (dest_path, url))

    def set_choices(self, url: str, dest_dir: str, quality: str) -> None:
        with self._transaction() as conn:
            conn.execute("UPDATE videos SET dest_dir = ?, quality = ? WHERE url = ?", (dest_dir, quality, url))

    def in_queue_order(self, pending: list[str]) -> list[str]:
        """What is waiting to run, first first: the pending urls and those not started."""
        with self._transaction() as conn:
            placeholders = ",".join("?" * len(pending))
            rows = conn.execute(
                f"SELECT url FROM videos WHERE (hidden = 0 AND status IN (?, ?)) OR url IN ({placeholders}) "
                f"ORDER BY {_QUEUE_ORDER}",
                (QUEUED, PAUSED, *pending),
            ).fetchall()
            return [row["url"] for row in rows]

    def set_queue_order(self, urls: list[str]) -> None:
        with self._transaction() as conn:
            conn.executemany("UPDATE videos SET position = ? WHERE url = ?", [(n, url) for n, url in enumerate(urls)])

    def change_url(self, url: str, new_url: str) -> None:
        """The same download at a new address."""
        with self._transaction() as conn:
            conn.execute(
                "UPDATE videos SET url = ?, status = ?, error = NULL, updated_at = datetime('now') WHERE url = ?",
                (new_url, PAUSED, url),
            )

    def hide(self, urls: list[str]) -> None:
        with self._transaction() as conn:
            conn.executemany("UPDATE videos SET hidden = 1 WHERE url = ?", [(url,) for url in urls])

    def forget(self, urls: list[str]) -> None:
        with self._transaction() as conn:
            conn.executemany("DELETE FROM videos WHERE url = ?", [(url,) for url in urls])

    def set_metadata(
        self,
        url: str,
        title: str | None,
        duration: float | None,
        filesize: int | None = None,
        thumbnail: str | None = None,
    ) -> None:
        with self._transaction() as conn:
            conn.execute(
                "UPDATE videos SET title = COALESCE(?, title), duration = COALESCE(?, duration), "
                "filesize = COALESCE(?, filesize), thumbnail = COALESCE(?, thumbnail), "
                "updated_at = datetime('now') WHERE url = ?",
                (title, duration, filesize, thumbnail, url),
            )

    def get(self, url: str) -> VideoRecord | None:
        return self.get_records([url]).get(url)

    def get_records(self, urls: list[str]) -> dict[str, VideoRecord]:
        """Records for the urls that exist; unknown urls are omitted."""
        if not urls:
            return {}
        with self._transaction() as conn:
            placeholders = ",".join("?" * len(urls))
            rows = conn.execute(f"SELECT * FROM videos WHERE url IN ({placeholders})", urls).fetchall()
            return {row["url"]: _row_to_record(row) for row in rows}

    def list_all(self) -> list[VideoRecord]:
        with self._transaction() as conn:
            rows = conn.execute("SELECT * FROM videos WHERE hidden = 0 ORDER BY added_at DESC, rowid").fetchall()
            return [_row_to_record(row) for row in rows]

    @contextmanager
    def _transaction(self) -> Iterator[sqlite3.Connection]:
        try:
            yield self._conn
            self._conn.commit()
        except Exception:
            self._conn.rollback()
            raise


def _row_to_record(row: sqlite3.Row) -> VideoRecord:
    return VideoRecord(
        url=row["url"],
        status=row["status"],
        dest_path=row["dest_path"],
        error=row["error"],
        title=row["title"],
        duration=row["duration"],
        filesize=row["filesize"],
        thumbnail=row["thumbnail"],
        quality=row["quality"],
        dest_dir=row["dest_dir"],
        added_at=row["added_at"],
    )
