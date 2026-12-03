#!/usr/bin/env python3
"""Outbound-safe query wrapper for Hermes Agent (`honest-logger` skill).

- Strictly excludes `#private` entries (hard boundary, no opt-out flag exposed).
- Passes all matched entries through the local 3-tier `RedactionGateway`.
- Surfaces unnamed anonymous speaker IDs (`SPK_xxx`) and counts so Hermes can
  ask the user for confirmation during evening reviews without guessing.
"""

from __future__ import annotations

import argparse
from collections import Counter
import json
from pathlib import Path
import sys

from pipeline.privacy.redactor import RedactionGateway
from pipeline.store.query import LogQueryEngine


def run_safe_query(
    *,
    data_dir: Path | str = Path("data"),
    date: str | None = None,
    start_date: str | None = None,
    end_date: str | None = None,
    entry_types: list[str] | None = None,
    speaker: str | None = None,
    tag: str | None = None,
    keyword: str | None = None,
) -> dict[str, object]:
    data_path = Path(data_dir)
    engine = LogQueryEngine(data_path)
    entries = engine.query(
        date=date,
        start_date=start_date,
        end_date=end_date,
        entry_types=entry_types,
        speaker=speaker,
        tag=tag,
        keyword=keyword,
        include_private=False,
    )

    gateway = RedactionGateway(data_path)
    redacted = gateway.redact_entries(entries)

    unnamed_counts: Counter[str] = Counter()
    for e in entries:
        if (
            e.speaker_id
            and e.speaker_id.startswith("SPK_")
            and e.speaker_display == e.speaker_id
        ):
            unnamed_counts[e.speaker_id] += 1

    return {
        "found": len(redacted),
        "unnamed_speakers": dict(unnamed_counts),
        "entries": redacted,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Outbound-safe redacted log query for Hermes Agent."
    )
    parser.add_argument("--data-dir", default="data", help="Private data directory")
    parser.add_argument("--date", help="Exact date YYYY-MM-DD")
    parser.add_argument("--from", dest="start_date", help="Start date YYYY-MM-DD")
    parser.add_argument("--to", dest="end_date", help="End date YYYY-MM-DD")
    parser.add_argument("--type", dest="entry_types", action="append", help="Entry type filter")
    parser.add_argument("--speaker", help="Speaker ID or mapped display name")
    parser.add_argument("--tag", help="Tag filter")
    parser.add_argument("--keyword", help="Keyword filter")
    args = parser.parse_args(argv)

    result = run_safe_query(
        data_dir=args.data_dir,
        date=args.date,
        start_date=args.start_date,
        end_date=args.end_date,
        entry_types=args.entry_types,
        speaker=args.speaker,
        tag=args.tag,
        keyword=args.keyword,
    )
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
