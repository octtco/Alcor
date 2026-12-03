"""Strict append-only daily Markdown log writer.

Enforces Honesty Rule #1:
- Daily log files are written exclusively with O_APPEND under an exclusive advisory lock.
- No edit, overwrite, truncate, or delete operations are exposed.
- Corrections must be appended as `[更正]` entries.
"""

from __future__ import annotations

from datetime import date, datetime
import fcntl
import os
from pathlib import Path
from typing import Iterable

from pipeline.store.models import (
    AmbientEntry,
    CorrectionEntry,
    HealthSnapshot,
    MarkerEntry,
    SpeechEntry,
)

DAILY_HEADER_TEMPLATE = (
    "# {day}\n\n"
    "> 诚实记录原始日志（只追加，不篡改；勘误仅允许追加 `[更正]`）\n\n"
)


class AppendOnlyLogStore:
    """Append-only writer for `data/logs/YYYY-MM-DD.md`."""

    def __init__(self, data_dir: Path | str = Path("data")) -> None:
        self.data_dir = Path(data_dir)
        self.logs_dir = self.data_dir / "logs"

    def log_path(self, day: date | str) -> Path:
        day_str = day.isoformat() if isinstance(day, date) else day
        return self.logs_dir / f"{day_str}.md"

    def _append_block(self, day: date, block: str) -> Path:
        if not block.endswith("\n"):
            block += "\n"
        self.logs_dir.mkdir(parents=True, exist_ok=True)
        path = self.log_path(day)
        lock_path = self.logs_dir / f".{day.isoformat()}.lock"

        with open(lock_path, "a+", encoding="utf-8") as lock_file:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
            try:
                needs_header = not path.exists() or path.stat().st_size == 0
                fd = os.open(
                    path,
                    os.O_WRONLY | os.O_APPEND | os.O_CREAT,
                    0o644,
                )
                try:
                    payload = ""
                    if needs_header:
                        payload += DAILY_HEADER_TEMPLATE.format(day=day.isoformat())
                    payload += block
                    os.write(fd, payload.encode("utf-8"))
                    os.fsync(fd)
                finally:
                    os.close(fd)
            finally:
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)
        return path

    def append_blocks(self, day: date, blocks: Iterable[str]) -> Path:
        """Atomically append multiple pre-formatted Markdown blocks under one lock."""
        normalized = [b if b.endswith("\n") else f"{b}\n" for b in blocks if b]
        if not normalized:
            return self.log_path(day)
        return self._append_block(day, "".join(normalized))

    def append_health(
        self,
        *,
        timestamp: datetime,
        summary: str,
        tags: Iterable[str] | None = None,
    ) -> Path:
        entry = HealthSnapshot(
            timestamp=timestamp,
            summary=summary,
            tags=tuple(tags or ()),
        )
        return self._append_block(entry.log_date(), entry.to_markdown())

    def append_ambient(
        self,
        *,
        start: datetime,
        end: datetime,
        description: str,
        audio_ref: str | None = None,
        biometrics: str | None = None,
        tags: Iterable[str] | None = None,
    ) -> Path:
        entry = AmbientEntry(
            start=start,
            end=end,
            description=description,
            audio_ref=audio_ref,
            biometrics=biometrics,
            tags=tuple(tags or ()),
        )
        return self._append_block(entry.log_date(), entry.to_markdown())

    def append_speech(
        self,
        *,
        start: datetime,
        end: datetime,
        text: str,
        speaker_id: str = "我",
        audio_ref: str | None = None,
        biometrics: str | None = None,
        tags: Iterable[str] | None = None,
    ) -> Path:
        entry = SpeechEntry(
            start=start,
            end=end,
            text=text,
            speaker_id=speaker_id,
            audio_ref=audio_ref,
            biometrics=biometrics,
            tags=tuple(tags or ()),
        )
        return self._append_block(entry.log_date(), entry.to_markdown())

    def append_marker(
        self,
        *,
        timestamp: datetime,
        label: str = "手腕标记",
        biometrics: str | None = None,
        tags: Iterable[str] | None = None,
    ) -> Path:
        entry = MarkerEntry(
            timestamp=timestamp,
            label=label,
            biometrics=biometrics,
            tags=tuple(tags or ()),
        )
        return self._append_block(entry.log_date(), entry.to_markdown())

    def append_correction(
        self,
        *,
        timestamp: datetime,
        target_ref: str,
        note: str,
        tags: Iterable[str] | None = None,
    ) -> Path:
        entry = CorrectionEntry(
            timestamp=timestamp,
            target_ref=target_ref,
            note=note,
            tags=tuple(tags or ()),
        )
        return self._append_block(entry.log_date(), entry.to_markdown())
