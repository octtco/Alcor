"""CLI for testing and operating the local outbound privacy redaction gateway (`pa-privacy`)."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys

from pipeline.privacy.redactor import RedactionGateway
from pipeline.store.query import LogQueryEngine


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="pa-privacy",
        description="Outbound PII redaction and local re-hydration CLI.",
    )
    parser.add_argument("--data-dir", default="data", help="Private data directory")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("init-map", help="Create starter data/profile/redaction_map.yaml")

    rd = sub.add_parser("redact", help="Redact raw text or queried logs for cloud LLM")
    rd.add_argument("text", nargs="?", help="Inline text to redact")
    rd.add_argument("--date", help="Query and redact logs for YYYY-MM-DD")
    rd.add_argument("--from", dest="start_date", help="Start date YYYY-MM-DD")
    rd.add_argument("--to", dest="end_date", help="End date YYYY-MM-DD")
    rd.add_argument("--keyword", help="Optional keyword filter")

    rh = sub.add_parser("rehydrate", help="Restore pseudonyms in text back to real local values")
    rh.add_argument("text", help="Text containing [人_1] / [公司_1] placeholders")

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    data_dir = Path(args.data_dir)
    gateway = RedactionGateway(data_dir)

    if args.command == "init-map":
        path = gateway.init_redaction_map()
        print(f"Redaction map ready: {path}")
        return 0

    if args.command == "redact":
        if args.text is not None:
            print(gateway.redact_text(args.text))
            return 0
        engine = LogQueryEngine(data_dir)
        entries = engine.query(
            date=args.date,
            start_date=args.start_date,
            end_date=args.end_date,
            keyword=args.keyword,
            include_private=False,
        )
        safe = gateway.redact_entries(entries)
        print(json.dumps(safe, ensure_ascii=False, indent=2))
        return 0

    if args.command == "rehydrate":
        print(gateway.rehydrate_text(args.text))
        return 0

    return 1


if __name__ == "__main__":
    sys.exit(main())
