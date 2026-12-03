"""Idempotent ingest processor shared by HTTP server and R2 pull-and-delete relay."""

from __future__ import annotations

from datetime import datetime
import json
from pathlib import Path
from typing import Any, Callable

from pipeline.align.biometrics import HealthTimeline, summarize_health_batch
from pipeline.store.backup import DataGitBackup
from pipeline.store.writer import AppendOnlyLogStore


def _parse_iso(value: str | None) -> datetime:
    if not value:
        return datetime.now().astimezone()
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _safe_filename(name: str, fallback: str) -> str:
    cleaned = Path(name).name.strip()
    return cleaned if cleaned and cleaned not in {".", ".."} else fallback


class IngestProcessor:
    """Archives raw uploads under `data/raw/YYYY-MM-DD/` and appends facts to daily logs.

    Reliability guarantee:
    - Raw audio is archived idempotently (retrying the same `item_id` will not rewrite an
      already-archived file), while `item_id` is only recorded as fully delivered AFTER
      `on_audio_archived` succeeds. If processing fails on attempt 1, attempt 2 recovers cleanly.
    """

    def __init__(
        self,
        data_dir: Path | str = Path("data"),
        *,
        auto_backup: bool = False,
        on_audio_archived: Callable[[Path, dict[str, Any]], Any] | None = None,
    ) -> None:
        self.data_dir = Path(data_dir)
        self.raw_dir = self.data_dir / "raw"
        self.store = AppendOnlyLogStore(self.data_dir)
        self.timeline = HealthTimeline(self.data_dir)
        self.backup = DataGitBackup(self.data_dir)
        self.auto_backup = auto_backup
        self.on_audio_archived = on_audio_archived
        self._dedup_path = self.raw_dir / ".ingested_ids.jsonl"

    def _is_duplicate(self, item_id: str | None) -> bool:
        if not item_id or not self._dedup_path.exists():
            return False
        for line in self._dedup_path.read_text(encoding="utf-8").splitlines():
            if line.strip() == item_id:
                return True
        return False

    def _record_delivered(self, item_id: str | None) -> None:
        if not item_id:
            return
        self.raw_dir.mkdir(parents=True, exist_ok=True)
        with open(self._dedup_path, "a", encoding="utf-8") as f:
            f.write(f"{item_id}\n")

    def ingest_audio(
        self,
        *,
        item_id: str,
        filename: str,
        payload: bytes,
        meta: dict[str, Any],
    ) -> dict[str, Any]:
        if self._is_duplicate(item_id):
            return {"status": "duplicate", "item_id": item_id}

        started = _parse_iso(meta.get("startedAt"))
        day = started.strftime("%Y-%m-%d")
        day_dir = self.raw_dir / day
        day_dir.mkdir(parents=True, exist_ok=True)

        safe_name = _safe_filename(meta.get("filename") or filename, f"{item_id}.m4a")
        audio_path = day_dir / safe_name
        meta_path = day_dir / f"{safe_name}.meta.json"

        # Archive idempotently: if a previous attempt archived the file but callback failed,
        # keep the archived audio intact instead of rewriting it.
        archived_now = False
        if not audio_path.exists():
            audio_path.write_bytes(payload)
            archived_now = True
        if not meta_path.exists():
            meta_path.write_text(
                json.dumps(meta, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )

        # Invoke callback BEFORE marking item_id delivered so failures remain retryable.
        # If the callback hands off work to a durable async worker (`queued: True`), the worker
        # owns calling `_record_delivered(item_id)` & `backup` once transcription succeeds.
        process_result: Any = None
        if self.on_audio_archived:
            process_result = self.on_audio_archived(audio_path, meta)

        is_async_queued = isinstance(process_result, dict) and bool(process_result.get("queued"))
        if not is_async_queued:
            self._record_delivered(item_id)
            if self.auto_backup:
                self.backup.commit_snapshot(f"ingest(audio): {day}/{safe_name}")

        response: dict[str, Any] = {
            "status": "ok",
            "item_id": item_id,
            "saved_path": str(audio_path.relative_to(self.data_dir)),
            "archived_now": archived_now,
            "bytes": len(payload),
        }
        if isinstance(process_result, dict):
            response["processed"] = process_result
        return response

    def ingest_marker(
        self,
        *,
        item_id: str,
        payload: bytes,
    ) -> dict[str, Any]:
        if self._is_duplicate(item_id):
            return {"status": "duplicate", "item_id": item_id}

        marker = json.loads(payload.decode("utf-8"))
        ts = _parse_iso(marker.get("timestamp"))
        day = ts.strftime("%Y-%m-%d")
        day_dir = self.raw_dir / day
        day_dir.mkdir(parents=True, exist_ok=True)

        with open(day_dir / "markers.jsonl", "a", encoding="utf-8") as f:
            f.write(json.dumps(marker, ensure_ascii=False) + "\n")

        biometrics = self.timeline.format_window_biometrics(ts, ts)
        log_path = self.store.append_marker(
            timestamp=ts,
            label=marker.get("label") or "手腕标记",
            biometrics=biometrics,
            tags=marker.get("tags") or [],
        )
        self._record_delivered(item_id)
        if self.auto_backup:
            self.backup.commit_snapshot(f"ingest(marker): {day}")

        return {
            "status": "ok",
            "item_id": item_id,
            "log_path": str(log_path.relative_to(self.data_dir)),
        }

    def ingest_health(
        self,
        *,
        item_id: str,
        payload: bytes,
    ) -> dict[str, Any]:
        if self._is_duplicate(item_id):
            return {"status": "duplicate", "item_id": item_id}

        batch = json.loads(payload.decode("utf-8"))
        exported_at = _parse_iso(batch.get("exportedAt"))
        day = exported_at.strftime("%Y-%m-%d")
        day_dir = self.raw_dir / day
        day_dir.mkdir(parents=True, exist_ok=True)

        batch_id = batch.get("id") or item_id
        raw_file = day_dir / f"health_{_safe_filename(batch_id, item_id)}.json"
        raw_file.write_text(
            json.dumps(batch, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )

        samples = batch.get("samples") or []
        # Route every sample to its own sampling date (fixes cross-midnight exports).
        self.timeline.append_samples(samples, fallback_day=day)

        summary = summarize_health_batch(samples)
        if summary:
            self.store.append_health(timestamp=exported_at, summary=summary)

        self._record_delivered(item_id)
        if self.auto_backup:
            self.backup.commit_snapshot(f"ingest(health): {day}")

        return {
            "status": "ok",
            "item_id": item_id,
            "samples": len(samples),
            "summary": summary,
        }
