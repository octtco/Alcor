"""Read-only query engine and local speaker directory for daily logs."""

from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path
import re
from typing import Iterable

from pipeline.store.models import PRIVATE_TAG, ParsedEntry, extract_tags

_ENTRY_HEADER_RE = re.compile(
    r"^- \[(?P<ts>[^\]]+)\]\s+`(?P<type>[^`]+)`\s*(?P<rest>.*)$"
)
_SPEAKER_RE = re.compile(r"^`\[(?P<spk>[^\]]+)\]`\s*(?P<rest>.*)$")
_AUDIO_REF_RE = re.compile(r"`(raw/[^`]+)`")
_DATE_FILE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}\.md$")


class SpeakerDirectory:
    """Local mapping from anonymous speaker IDs (e.g. SPK_003) to user-confirmed names.

    Stored locally in `data/profile/voiceprints/speakers.json`. Historical logs keep
    stable `SPK_xxx` IDs and are never mutated when a speaker is named.
    """

    def __init__(self, data_dir: Path | str = Path("data")) -> None:
        self.data_dir = Path(data_dir)
        self.path = self.data_dir / "profile" / "voiceprints" / "speakers.json"

    def load(self) -> dict[str, dict[str, str]]:
        if not self.path.exists():
            return {}
        return json.loads(self.path.read_text(encoding="utf-8"))

    def bind_name(self, speaker_id: str, display_name: str, note: str = "") -> None:
        speaker_id = speaker_id.strip()
        display_name = display_name.strip()
        if not speaker_id or not display_name:
            raise ValueError("speaker_id and display_name must be non-empty")
        data = self.load()
        data[speaker_id] = {
            "name": display_name,
            "note": note.strip(),
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(
            json.dumps(data, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )

    def resolve(self, speaker_id: str | None) -> str | None:
        if not speaker_id:
            return None
        mapping = self.load()
        info = mapping.get(speaker_id)
        return info["name"] if info and info.get("name") else speaker_id


class LogQueryEngine:
    """Traceable read-only query engine over `data/logs/YYYY-MM-DD.md`."""

    def __init__(self, data_dir: Path | str = Path("data")) -> None:
        self.data_dir = Path(data_dir)
        self.logs_dir = self.data_dir / "logs"
        self.speakers = SpeakerDirectory(self.data_dir)

    def _list_log_files(
        self,
        *,
        start_date: str | None = None,
        end_date: str | None = None,
    ) -> list[Path]:
        if not self.logs_dir.exists():
            return []
        files: list[Path] = []
        for path in sorted(self.logs_dir.iterdir()):
            if not path.is_file() or not _DATE_FILE_RE.match(path.name):
                continue
            day = path.stem
            if start_date and day < start_date:
                continue
            if end_date and day > end_date:
                continue
            files.append(path)
        return files

    def parse_file(
        self,
        path: Path,
        *,
        speaker_map: dict[str, dict[str, str]] | None = None,
    ) -> list[ParsedEntry]:
        lines = path.read_text(encoding="utf-8").splitlines()
        log_date = path.stem
        speakers = speaker_map if speaker_map is not None else self.speakers.load()
        entries: list[ParsedEntry] = []

        i = 0
        total = len(lines)
        while i < total:
            line = lines[i]
            match = _ENTRY_HEADER_RE.match(line)
            if not match:
                i += 1
                continue

            line_start = i + 1
            ts = match.group("ts").strip()
            entry_type = match.group("type").strip()
            rest = match.group("rest").strip()

            speaker_id: str | None = None
            speaker_display: str | None = None
            spk_match = _SPEAKER_RE.match(rest)
            if spk_match:
                speaker_id = spk_match.group("spk").strip()
                info = speakers.get(speaker_id)
                speaker_display = info["name"] if info and info.get("name") else speaker_id
                rest = spk_match.group("rest").strip()

            audio_match = _AUDIO_REF_RE.search(rest)
            audio_ref = audio_match.group(1) if audio_match else None

            body_lines: list[str] = []
            j = i + 1
            while j < total and lines[j].startswith("  > "):
                body_lines.append(lines[j][4:])
                j += 1
            line_end = j

            body = "\n".join(body_lines)
            tags = tuple(extract_tags(f"{line}\n{body}"))
            is_private = PRIVATE_TAG in tags

            entries.append(
                ParsedEntry(
                    log_date=log_date,
                    line_start=line_start,
                    line_end=line_end,
                    timestamp=ts,
                    entry_type=entry_type,
                    header_text=rest,
                    body=body,
                    speaker_id=speaker_id,
                    speaker_display=speaker_display,
                    audio_ref=audio_ref,
                    tags=tags,
                    is_private=is_private,
                )
            )
            i = j

        return entries

    def query(
        self,
        *,
        date: str | None = None,
        start_date: str | None = None,
        end_date: str | None = None,
        entry_types: Iterable[str] | None = None,
        speaker: str | None = None,
        tag: str | None = None,
        keyword: str | None = None,
        include_private: bool = False,
    ) -> list[ParsedEntry]:
        """Search daily logs with strict privacy filtering by default."""
        if date:
            start_date = date
            end_date = date

        allowed_types = set(entry_types) if entry_types else None
        norm_tag = None
        if tag:
            norm_tag = tag.strip()
            if norm_tag and not norm_tag.startswith("#"):
                norm_tag = f"#{norm_tag}"
        speaker_needle = speaker.strip().lower() if speaker else None
        keyword_needle = keyword.strip().lower() if keyword else None

        speaker_map = self.speakers.load()
        results: list[ParsedEntry] = []

        for path in self._list_log_files(start_date=start_date, end_date=end_date):
            for entry in self.parse_file(path, speaker_map=speaker_map):
                if entry.is_private and not include_private:
                    continue
                if allowed_types and entry.entry_type not in allowed_types:
                    continue
                if speaker_needle:
                    spk_candidates = {
                        (entry.speaker_id or "").lower(),
                        (entry.speaker_display or "").lower(),
                    }
                    if speaker_needle not in spk_candidates:
                        continue
                if norm_tag and norm_tag not in entry.tags:
                    continue
                if keyword_needle:
                    haystack = f"{entry.header_text}\n{entry.body}".lower()
                    if keyword_needle not in haystack:
                        continue
                results.append(entry)

        return results
