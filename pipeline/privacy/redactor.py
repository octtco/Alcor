"""Three-tier outbound PII redaction, deterministic pseudonymization, and local re-hydration.

Guarantees:
- Entries tagged `#private` are hard-blocked before redaction and never leave the Mac.
- Tier 1: User dictionary (`redaction_map.yaml`) + bound speaker names + high-precision PII regexes.
- Tier 2: Optional pluggable local lightweight NER / small LLM (e.g. Ollama qwen2.5:3b) for unseen entities.
- Tier 3: Deterministic local `pseudonym_vault.json` (0600 permissions) enables lossless local re-hydration
  while keeping cross-day entity continuity and exact `logs/YYYY-MM-DD.md#L...` citations intact.
"""

from __future__ import annotations

from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
from typing import Any, Iterable, Protocol
import urllib.request

import yaml

from pipeline.store.models import ParsedEntry
from pipeline.store.query import SpeakerDirectory

STARTER_REDACTION_MAP = """# 用户自定义敏感词库（本地生效，永不上传云端）
# 每个条目会被一致地替换为稳定假名（如 [人_1]、[公司_1]），跨天复盘仍可关联同一实体。
people: []
orgs: []
places: []
projects: []
custom: []
"""

_CATEGORY_PREFIX: dict[str, str] = {
    "people": "人",
    "orgs": "公司",
    "places": "地点",
    "projects": "项目",
    "custom": "敏感词",
    "phone": "PHONE",
    "id_card": "ID",
    "bank_card": "CARD",
    "email": "EMAIL",
    "url": "URL",
    "ip": "IP",
}

_REGEX_RULES: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("email", re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")),
    ("url", re.compile(r"https?://[^\s<>\"'）)]+")),
    ("id_card", re.compile(r"(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)")),
    ("bank_card", re.compile(r"(?<!\d)(?:\d{16,19})(?!\d)")),
    ("phone", re.compile(r"(?<!\d)1[3-9]\d{9}(?!\d)")),
    ("ip", re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b")),
)


@dataclass(frozen=True)
class EntitySpan:
    text: str
    category: str


class LocalEntityScanner(Protocol):
    """Tier 2 pluggable local NER / lightweight LLM entity scanner."""

    def scan(self, text: str) -> list[EntitySpan]: ...


class OllamaEntityScanner:
    """Optional Tier 2 scanner calling a local Ollama model (e.g. qwen2.5:3b)."""

    def __init__(
        self,
        *,
        endpoint: str = "http://127.0.0.1:11434/api/generate",
        model: str = "qwen2.5:3b",
        timeout_seconds: float = 15.0,
    ) -> None:
        self.endpoint = endpoint
        self.model = model
        self.timeout_seconds = timeout_seconds

    def scan(self, text: str) -> list[EntitySpan]:
        prompt = (
            "从下面文本中提取需要脱敏的真实人名(people)、公司或机构名(orgs)、具体地址或医院名(places)。"
            "忽略已经是 [人_1] 这种占位符的内容。只返回 JSON 数组，格式如 "
            '[{"text": "张三", "category": "people"}]，没有则返回 []。\n\n文本：\n'
            + text
        )
        req_body = json.dumps(
            {"model": self.model, "prompt": prompt, "stream": False, "format": "json"}
        ).encode("utf-8")
        req = urllib.request.Request(
            self.endpoint,
            data=req_body,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=self.timeout_seconds) as resp:
            outer = json.loads(resp.read().decode("utf-8"))
        raw_response = outer.get("response", "[]")
        parsed = json.loads(raw_response)
        if not isinstance(parsed, list):
            return []
        spans: list[EntitySpan] = []
        for item in parsed:
            if not isinstance(item, dict):
                continue
            val = str(item.get("text") or "").strip()
            cat = str(item.get("category") or "custom").strip()
            if val and not (val.startswith("[") and val.endswith("]")):
                spans.append(EntitySpan(text=val, category=cat if cat in _CATEGORY_PREFIX else "custom"))
        return spans


class PseudonymVault:
    """Persistent local bidirectional mapping (`real_value <-> [TAG_N]`)."""

    def __init__(self, vault_path: Path | str) -> None:
        self.path = Path(vault_path)
        self._forward: dict[str, str] = {}
        self._reverse: dict[str, str] = {}
        self._counters: dict[str, int] = {}
        self._load()

    def _load(self) -> None:
        if not self.path.exists():
            return
        data = json.loads(self.path.read_text(encoding="utf-8"))
        self._forward = dict(data.get("forward") or {})
        self._reverse = dict(data.get("reverse") or {})
        self._counters = {k: int(v) for k, v in (data.get("counters") or {}).items()}

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        payload = json.dumps(
            {
                "forward": self._forward,
                "reverse": self._reverse,
                "counters": self._counters,
            },
            ensure_ascii=False,
            indent=2,
        ) + "\n"
        self.path.write_text(payload, encoding="utf-8")
        try:
            os.chmod(self.path, 0o600)
        except OSError:
            pass

    def get_or_create(self, real_value: str, category: str) -> str:
        key = real_value.strip()
        if not key:
            return real_value
        if key in self._forward:
            return self._forward[key]
        prefix = _CATEGORY_PREFIX.get(category, "敏感词")
        next_idx = self._counters.get(prefix, 0) + 1
        self._counters[prefix] = next_idx
        token = f"[{prefix}_{next_idx}]"
        self._forward[key] = token
        self._reverse[token] = key
        self._save()
        return token

    def rehydrate(self, text: str) -> str:
        if not self._reverse:
            return text
        result = text
        # Replace longest tokens first to avoid partial collisions
        for token in sorted(self._reverse.keys(), key=len, reverse=True):
            result = result.replace(token, self._reverse[token])
        return result


class RedactionGateway:
    """End-to-end outbound redaction and local re-hydration gateway."""

    def __init__(
        self,
        data_dir: Path | str = Path("data"),
        *,
        redaction_map_path: Path | str | None = None,
        vault_path: Path | str | None = None,
        tier2_scanner: LocalEntityScanner | None = None,
    ) -> None:
        self.data_dir = Path(data_dir)
        self.map_path = (
            Path(redaction_map_path)
            if redaction_map_path
            else self.data_dir / "profile" / "redaction_map.yaml"
        )
        self.vault = PseudonymVault(
            vault_path or (self.data_dir / "profile" / "pseudonym_vault.json")
        )
        self.speakers = SpeakerDirectory(self.data_dir)
        self.tier2_scanner = tier2_scanner

    def init_redaction_map(self) -> Path:
        self.map_path.parent.mkdir(parents=True, exist_ok=True)
        if not self.map_path.exists():
            self.map_path.write_text(STARTER_REDACTION_MAP, encoding="utf-8")
        return self.map_path

    def _load_dictionary_terms(self) -> list[tuple[str, str]]:
        terms: list[tuple[str, str]] = []
        if self.map_path.exists():
            raw = yaml.safe_load(self.map_path.read_text(encoding="utf-8")) or {}
            if isinstance(raw, dict):
                for category, values in raw.items():
                    if not isinstance(values, list):
                        continue
                    for val in values:
                        s = str(val).strip()
                        if s:
                            terms.append((s, str(category)))

        # Automatically include bound speaker names from local SpeakerDirectory
        for spk_id, info in self.speakers.load().items():
            name = str(info.get("name") or "").strip()
            if name and name != "我" and name != spk_id:
                terms.append((name, "people"))

        # Deduplicate and sort longest-first so longer names match before substrings
        dedup: dict[str, str] = {}
        for term, cat in terms:
            dedup.setdefault(term, cat)
        return sorted(dedup.items(), key=lambda pair: len(pair[0]), reverse=True)

    def redact_text(self, text: str) -> str:
        if not text:
            return text
        out = text

        # Tier 1a: High-precision PII regexes
        for category, pattern in _REGEX_RULES:
            out = pattern.sub(
                lambda m, cat=category: self.vault.get_or_create(m.group(0), cat),
                out,
            )

        # Tier 1b: User dictionary + bound speaker names
        for term, category in self._load_dictionary_terms():
            if term in out:
                token = self.vault.get_or_create(term, category)
                out = out.replace(term, token)

        # Tier 2: Optional local lightweight NER / small LLM fallback
        if self.tier2_scanner is not None:
            spans = self.tier2_scanner.scan(out)
            for span in sorted(spans, key=lambda s: len(s.text), reverse=True):
                if span.text and span.text in out:
                    token = self.vault.get_or_create(span.text, span.category)
                    out = out.replace(span.text, token)

        return out

    def redact_entries(self, entries: Iterable[ParsedEntry]) -> list[dict[str, Any]]:
        """Filter out `#private` entries and redact remaining entries for cloud LLM input."""
        safe_records: list[dict[str, Any]] = []
        for entry in entries:
            if entry.is_private:
                continue
            speaker_out = entry.speaker_display or entry.speaker_id
            if speaker_out and speaker_out != "我" and not speaker_out.startswith("SPK_"):
                speaker_out = self.vault.get_or_create(speaker_out, "people")

            safe_records.append(
                {
                    "date": entry.log_date,
                    "citation": entry.citation(),
                    "timestamp": entry.timestamp,
                    "type": entry.entry_type,
                    "speaker": speaker_out,
                    "tags": list(entry.tags),
                    "header_text": self.redact_text(entry.header_text),
                    "body": self.redact_text(entry.body),
                }
            )
        return safe_records

    def rehydrate_text(self, text: str) -> str:
        """Restore local real names/values in a cloud LLM's response."""
        return self.vault.rehydrate(text)
