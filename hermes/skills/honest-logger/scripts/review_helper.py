#!/usr/bin/env python3
"""Citation verifier, local pseudonym re-hydrator, and review archiver for Hermes Agent.

Enforces Honesty Rule #3:
- Validates every `logs/YYYY-MM-DD.md#L<start>-L<end>` citation in a review draft
  against actual files and line counts under `data/logs/`.
- Rejects fabricated or out-of-range citations when `strict=True`.
- Re-hydrates `[人_1]` / `[公司_1]` placeholders locally before writing to `data/reviews/`.
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import json
from pathlib import Path
import re
import sys

from pipeline.privacy.redactor import RedactionGateway
from pipeline.store.backup import DataGitBackup

_CITATION_RE = re.compile(r"logs/(?P<day>\d{4}-\d{2}-\d{2})\.md#L(?P<start>\d+)-L(?P<end>\d+)")


@dataclass(frozen=True)
class CitationCheckResult:
    valid_citations: list[str]
    invalid_citations: list[str]

    @property
    def ok(self) -> bool:
        return len(self.invalid_citations) == 0


def verify_citations(text: str, data_dir: Path | str = Path("data")) -> CitationCheckResult:
    logs_dir = Path(data_dir) / "logs"
    valid: list[str] = []
    invalid: list[str] = []
    line_count_cache: dict[str, int] = {}

    for match in _CITATION_RE.finditer(text):
        cite = match.group(0)
        day = match.group("day")
        start = int(match.group("start"))
        end = int(match.group("end"))

        if day not in line_count_cache:
            log_path = logs_dir / f"{day}.md"
            if log_path.exists():
                line_count_cache[day] = len(log_path.read_text(encoding="utf-8").splitlines())
            else:
                line_count_cache[day] = 0

        total_lines = line_count_cache[day]
        if total_lines > 0 and 1 <= start <= end <= total_lines:
            valid.append(cite)
        else:
            invalid.append(cite)

    return CitationCheckResult(valid_citations=valid, invalid_citations=invalid)


def finalize_review(
    *,
    draft_text: str,
    kind: str,
    label: str,
    data_dir: Path | str = Path("data"),
    strict: bool = True,
    backup: bool = False,
) -> dict[str, object]:
    data_path = Path(data_dir)
    check = verify_citations(draft_text, data_path)
    if strict and not check.ok:
        raise ValueError(
            f"检测到无效或编造的溯源引用: {', '.join(check.invalid_citations)}"
        )

    gateway = RedactionGateway(data_path)
    restored_text = gateway.rehydrate_text(draft_text)

    safe_kind = re.sub(r"[^a-zA-Z0-9_-]", "", kind) or "review"
    safe_label = re.sub(r"[^a-zA-Z0-9_-]", "", label) or "untitled"
    out_dir = data_path / "reviews"
    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / f"{safe_kind}-{safe_label}.md"
    out_path.write_text(restored_text.rstrip() + "\n", encoding="utf-8")

    committed = False
    if backup:
        committed = DataGitBackup(data_path).commit_snapshot(
            message=f"review({safe_kind}): {safe_label}"
        )

    return {
        "saved_path": str(out_path),
        "valid_citations": len(check.valid_citations),
        "invalid_citations": check.invalid_citations,
        "git_committed": committed,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Verify citations, locally re-hydrate pseudonyms, and archive a review."
    )
    parser.add_argument("--data-dir", default="data", help="Private data directory")
    parser.add_argument("--kind", required=True, choices=["daily", "weekly", "monthly"])
    parser.add_argument("--label", required=True, help="Date or week label (e.g. 2026-11-28 or 2026-W48)")
    parser.add_argument("--input", required=True, help="Path to Markdown draft file, or '-' for stdin")
    parser.add_argument("--no-strict", action="store_true", help="Allow saving even if citations fail")
    parser.add_argument("--backup", action="store_true", help="Commit data/ snapshot after saving")
    args = parser.parse_args(argv)

    draft = (
        sys.stdin.read()
        if args.input == "-"
        else Path(args.input).read_text(encoding="utf-8")
    )

    try:
        result = finalize_review(
            draft_text=draft,
            kind=args.kind,
            label=args.label,
            data_dir=args.data_dir,
            strict=not args.no_strict,
            backup=args.backup,
        )
    except ValueError as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 2

    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
