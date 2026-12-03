"""Data models and canonical Markdown formatters for append-only daily logs."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime
import re
from typing import Iterable

PRIVATE_TAG = "#private"
_TAG_RE = re.compile(r"#[\w\u4e00-\u9fff-]+")


def normalize_tags(tags: Iterable[str] | None) -> list[str]:
    """Normalize tags to leading '#' without duplicates while preserving order."""
    if not tags:
        return []
    seen: set[str] = set()
    result: list[str] = []
    for raw in tags:
        cleaned = raw.strip()
        if not cleaned:
            continue
        if not cleaned.startswith("#"):
            cleaned = f"#{cleaned}"
        if cleaned not in seen:
            seen.add(cleaned)
            result.append(cleaned)
    return result


def extract_tags(text: str) -> list[str]:
    """Extract all #tags from text while preserving order."""
    return normalize_tags(_TAG_RE.findall(text))


def _format_time_range(start: datetime, end: datetime | None = None) -> str:
    if end is None:
        return start.strftime("%H:%M:%S")
    return f"{start.strftime('%H:%M:%S')}–{end.strftime('%H:%M:%S')}"


def _format_quote_body(text: str) -> str:
    lines = text.strip().splitlines()
    if not lines:
        return ""
    return "\n".join(f"  > {line}" for line in lines)


def _format_metadata_tail(
    *,
    biometrics: str | None = None,
    audio_ref: str | None = None,
    tags: Iterable[str] | None = None,
) -> str:
    parts: list[str] = []
    if biometrics:
        parts.append(biometrics.strip())
    if audio_ref:
        parts.append(f"`{audio_ref.strip()}`")
    norm_tags = normalize_tags(tags)
    if norm_tags:
        parts.append(" ".join(norm_tags))
    if not parts:
        return ""
    return " ｜" + " ｜".join(parts)


@dataclass(frozen=True)
class HealthSnapshot:
    timestamp: datetime
    summary: str
    tags: tuple[str, ...] = field(default_factory=tuple)

    def log_date(self) -> date:
        return self.timestamp.date()

    def to_markdown(self) -> str:
        ts = _format_time_range(self.timestamp)
        tail = _format_metadata_tail(tags=self.tags)
        return f"- [{ts}] `生理` {self.summary.strip()}{tail}\n"


@dataclass(frozen=True)
class AmbientEntry:
    start: datetime
    end: datetime
    description: str
    audio_ref: str | None = None
    biometrics: str | None = None
    tags: tuple[str, ...] = field(default_factory=tuple)

    def log_date(self) -> date:
        return self.start.date()

    def to_markdown(self) -> str:
        ts = _format_time_range(self.start, self.end)
        tail = _format_metadata_tail(
            biometrics=self.biometrics,
            audio_ref=self.audio_ref,
            tags=self.tags,
        )
        return f"- [{ts}] `环境` {self.description.strip()}{tail}\n"


@dataclass(frozen=True)
class SpeechEntry:
    start: datetime
    end: datetime
    text: str
    speaker_id: str = "我"
    audio_ref: str | None = None
    biometrics: str | None = None
    tags: tuple[str, ...] = field(default_factory=tuple)

    def log_date(self) -> date:
        return self.start.date()

    def to_markdown(self) -> str:
        ts = _format_time_range(self.start, self.end)
        speaker = self.speaker_id.strip() or "未知"
        tail = _format_metadata_tail(
            biometrics=self.biometrics,
            audio_ref=self.audio_ref,
            tags=self.tags,
        )
        header = f"- [{ts}] `语音` `[{speaker}]`{tail}"
        quote = _format_quote_body(self.text)
        return f"{header}\n{quote}\n" if quote else f"{header}\n"


@dataclass(frozen=True)
class MarkerEntry:
    timestamp: datetime
    label: str = "手腕标记"
    biometrics: str | None = None
    tags: tuple[str, ...] = field(default_factory=tuple)

    def log_date(self) -> date:
        return self.timestamp.date()

    def to_markdown(self) -> str:
        ts = _format_time_range(self.timestamp)
        tail = _format_metadata_tail(biometrics=self.biometrics, tags=self.tags)
        return f"- [{ts}] `打点` ★ {self.label.strip()}{tail}\n"


@dataclass(frozen=True)
class CorrectionEntry:
    timestamp: datetime
    target_ref: str
    note: str
    tags: tuple[str, ...] = field(default_factory=tuple)

    def log_date(self) -> date:
        return self.timestamp.date()

    def to_markdown(self) -> str:
        ts = _format_time_range(self.timestamp)
        tail = _format_metadata_tail(tags=self.tags)
        return (
            f"- [{ts}] `[更正]` 针对 {self.target_ref.strip()}：{self.note.strip()}{tail}\n"
        )


@dataclass(frozen=True)
class ParsedEntry:
    """Structured record parsed from a daily append-only Markdown log."""

    log_date: str
    line_start: int
    line_end: int
    timestamp: str
    entry_type: str
    header_text: str
    body: str
    speaker_id: str | None = None
    speaker_display: str | None = None
    audio_ref: str | None = None
    tags: tuple[str, ...] = field(default_factory=tuple)
    is_private: bool = False

    def citation(self) -> str:
        """Stable source citation for traceable reviews."""
        return f"logs/{self.log_date}.md#L{self.line_start}-L{self.line_end}"

    def to_dict(self) -> dict[str, object]:
        return {
            "date": self.log_date,
            "citation": self.citation(),
            "line_start": self.line_start,
            "line_end": self.line_end,
            "timestamp": self.timestamp,
            "type": self.entry_type,
            "speaker_id": self.speaker_id,
            "speaker_display": self.speaker_display,
            "audio_ref": self.audio_ref,
            "tags": list(self.tags),
            "is_private": self.is_private,
            "header_text": self.header_text,
            "body": self.body,
        }
