"""Objective Apple Health timeline alignment, cross-midnight routing, and batch summarization."""

from __future__ import annotations

from datetime import date, datetime, timedelta
import json
from pathlib import Path
from typing import Any


def _parse_iso(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _to_epoch(dt: datetime) -> float:
    return dt.timestamp()


def summarize_health_batch(samples: list[dict[str, Any]]) -> str:
    """Summarize objective HealthKit samples without fabrication or interpretation."""
    if not samples:
        return ""

    parts: list[str] = []

    # Sleep stages
    sleep_seconds: dict[str, float] = {}
    for s in samples:
        if s.get("metric") == "sleep" and s.get("start") and s.get("end"):
            stage = str(s.get("category") or "asleep")
            dur = max(0.0, (_parse_iso(s["end"]) - _parse_iso(s["start"])).total_seconds())
            sleep_seconds[stage] = sleep_seconds.get(stage, 0.0) + dur

    asleep_total = sum(
        v for k, v in sleep_seconds.items() if k in {"asleep", "core", "deep", "rem"}
    )
    if asleep_total > 0:
        h, rem = divmod(int(asleep_total // 60), 60)
        stage_bits: list[str] = []
        for key, label in (("deep", "深睡"), ("rem", "REM"), ("awake", "清醒")):
            if sleep_seconds.get(key, 0) >= 60:
                mins = int(sleep_seconds[key] // 60)
                stage_bits.append(f"{label} {mins}m")
        detail = f"（{' / '.join(stage_bits)}）" if stage_bits else ""
        parts.append(f"睡眠 {h}h {rem}m{detail}")

    # Resting HR
    resting = [
        float(s["value"])
        for s in samples
        if s.get("metric") == "resting_hr" and s.get("value") is not None
    ]
    if resting:
        parts.append(f"静息心率 {round(resting[-1])} bpm")

    # HRV
    hrvs = [
        float(s["value"])
        for s in samples
        if s.get("metric") == "hrv_sdnn" and s.get("value") is not None
    ]
    if hrvs:
        parts.append(f"HRV {round(sum(hrvs) / len(hrvs))} ms")

    # Heart rate range
    hrs = [
        float(s["value"])
        for s in samples
        if s.get("metric") == "heart_rate" and s.get("value") is not None
    ]
    if hrs:
        lo, hi = round(min(hrs)), round(max(hrs))
        parts.append(f"心率 {lo}–{hi} bpm" if lo != hi else f"心率 {lo} bpm")

    # Steps
    steps = [
        float(s["value"])
        for s in samples
        if s.get("metric") == "steps" and s.get("value") is not None
    ]
    if steps:
        total_steps = round(sum(steps))
        if total_steps > 0:
            parts.append(f"步数 {total_steps}")

    return "｜".join(parts)


class HealthTimeline:
    """Stores and queries per-day Apple Health samples for minute-level timeline alignment.

    - Routes every sample to the file matching its own sampling date (`sample["start"]`),
      so post-midnight exports still land on the sample's true calendar day.
    - Queries all dates covered by `[start - margin, end + margin]` (plus the following day
      as a read-only compatibility fallback for any legacy cross-midnight export files).
    - Caches parsed day files in memory keyed by `(mtime_ns, size)` so aligning many speech
      segments within one audio chunk reads each day's JSONL file at most once.
    """

    def __init__(self, data_dir: Path | str = Path("data")) -> None:
        self.data_dir = Path(data_dir)
        self.raw_dir = self.data_dir / "raw"
        # day -> (mtime_ns, size, list[(epoch, metric, value)])
        self._day_cache: dict[str, tuple[int, int, list[tuple[float, str, float]]]] = {}

    def _timeline_path(self, day: str) -> Path:
        return self.raw_dir / day / "health_timeline.jsonl"

    def append_samples(
        self,
        day_or_samples: str | list[dict[str, Any]],
        samples: list[dict[str, Any]] | None = None,
        *,
        fallback_day: str | None = None,
    ) -> None:
        """Append samples bucketed by each sample's own start date.

        Supports both `append_samples(samples, fallback_day=...)` and the legacy
        signature `append_samples(fallback_day, samples)`.
        """
        if isinstance(day_or_samples, str):
            fallback = day_or_samples
            items = samples or []
        else:
            fallback = fallback_day
            items = day_or_samples

        if not items:
            return

        by_day: dict[str, list[dict[str, Any]]] = {}
        for sample in items:
            start_str = sample.get("start")
            if start_str:
                try:
                    sample_day = _parse_iso(str(start_str)).strftime("%Y-%m-%d")
                except ValueError:
                    sample_day = fallback or datetime.now().strftime("%Y-%m-%d")
            else:
                sample_day = fallback or datetime.now().strftime("%Y-%m-%d")
            by_day.setdefault(sample_day, []).append(sample)

        for target_day, day_items in by_day.items():
            path = self._timeline_path(target_day)
            path.parent.mkdir(parents=True, exist_ok=True)
            with open(path, "a", encoding="utf-8") as f:
                for sample in day_items:
                    f.write(json.dumps(sample, ensure_ascii=False) + "\n")
            self._day_cache.pop(target_day, None)

    def _load_day_entries(self, day: str) -> list[tuple[float, str, float]]:
        path = self._timeline_path(day)
        if not path.exists():
            self._day_cache.pop(day, None)
            return []

        stat = path.stat()
        cached = self._day_cache.get(day)
        if cached is not None and cached[0] == stat.st_mtime_ns and cached[1] == stat.st_size:
            return cached[2]

        parsed: list[tuple[float, str, float]] = []
        for line in path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            sample = json.loads(line)
            if sample.get("value") is None or not sample.get("start"):
                continue
            metric = str(sample.get("metric") or "")
            if metric not in {"heart_rate", "hrv_sdnn"}:
                continue
            try:
                sample_epoch = _to_epoch(_parse_iso(str(sample["start"])))
                val = float(sample["value"])
            except (TypeError, ValueError):
                continue
            parsed.append((sample_epoch, metric, val))

        self._day_cache[day] = (stat.st_mtime_ns, stat.st_size, parsed)
        return parsed

    @staticmethod
    def _candidate_days(win_start: datetime, win_end: datetime) -> list[str]:
        days: list[str] = []
        cursor: date = win_start.date()
        # Include win_end.date() + 1 day as a compatibility fallback for legacy files
        # where pre-midnight samples were written under the post-midnight export day.
        last_day: date = win_end.date() + timedelta(days=1)
        while cursor <= last_day:
            days.append(cursor.isoformat())
            cursor += timedelta(days=1)
        return days

    def format_window_biometrics(
        self,
        start: datetime,
        end: datetime,
        *,
        margin_minutes: int = 5,
    ) -> str | None:
        """Return aligned objective HR / HRV string around [start, end], or None if unavailable."""
        win_start_dt = start - timedelta(minutes=margin_minutes)
        win_end_dt = max(end, start) + timedelta(minutes=margin_minutes)
        win_start = _to_epoch(win_start_dt)
        win_end = _to_epoch(win_end_dt)

        hrs: list[tuple[float, float]] = []
        hrvs: list[float] = []
        seen: set[tuple[int, str, int]] = set()

        for day in self._candidate_days(win_start_dt, win_end_dt):
            for sample_epoch, metric, val in self._load_day_entries(day):
                if not (win_start <= sample_epoch <= win_end):
                    continue
                dedup_key = (int(round(sample_epoch)), metric, int(round(val * 100)))
                if dedup_key in seen:
                    continue
                seen.add(dedup_key)
                if metric == "heart_rate":
                    hrs.append((sample_epoch, val))
                elif metric == "hrv_sdnn":
                    hrvs.append(val)

        parts: list[str] = []
        if hrs:
            hrs.sort(key=lambda x: x[0])
            first_hr = round(hrs[0][1])
            last_hr = round(hrs[-1][1])
            if first_hr == last_hr:
                parts.append(f"HR {first_hr} bpm")
            else:
                parts.append(f"HR {first_hr}→{last_hr} bpm")
        if hrvs:
            parts.append(f"HRV {round(sum(hrvs) / len(hrvs))} ms")

        return "｜".join(parts) if parts else None
