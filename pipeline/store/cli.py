"""Command-line interface for Personal Agent append-only logs (`pa-log`)."""

from __future__ import annotations

import argparse
from datetime import datetime
import json
from pathlib import Path
import sys

from pipeline.store.backup import DataGitBackup
from pipeline.store.query import LogQueryEngine, SpeakerDirectory
from pipeline.store.writer import AppendOnlyLogStore


def _parse_dt(value: str | None) -> datetime:
    if not value:
        return datetime.now()
    return datetime.fromisoformat(value)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="pa-log",
        description="Honest append-only logger, query tool, and local Git backup.",
    )
    parser.add_argument(
        "--data-dir",
        default="data",
        help="Path to the private data directory (default: data)",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    # init
    sub.add_parser("init", help="Initialize data/ layout and standalone Git backup repo")

    # append
    append_p = sub.add_parser("append", help="Append an immutable record to daily log")
    append_sub = append_p.add_subparsers(dest="kind", required=True)

    sp = append_sub.add_parser("speech", help="Append a speech transcript entry")
    sp.add_argument("text", help="Verbatim spoken text")
    sp.add_argument("--speaker", default="我", help="Speaker ID (default: 我)")
    sp.add_argument("--start", help="ISO start timestamp (default: now)")
    sp.add_argument("--end", help="ISO end timestamp (default: same as start)")
    sp.add_argument("--audio-ref", help="Relative audio reference path")
    sp.add_argument("--biometrics", help="Aligned biometrics (e.g. 'HR 72 bpm')")
    sp.add_argument("--tag", action="append", default=[], help="Tag (repeatable)")

    am = append_sub.add_parser("ambient", help="Append an ambient sound summary")
    am.add_argument("description", help="Objective ambient description")
    am.add_argument("--start", help="ISO start timestamp (default: now)")
    am.add_argument("--end", help="ISO end timestamp (default: same as start)")
    am.add_argument("--audio-ref", help="Relative audio reference path")
    am.add_argument("--biometrics", help="Aligned biometrics")
    am.add_argument("--tag", action="append", default=[], help="Tag (repeatable)")

    mk = append_sub.add_parser("marker", help="Append a wrist moment marker")
    mk.add_argument("label", nargs="?", default="手腕标记", help="Marker label")
    mk.add_argument("--time", help="ISO timestamp (default: now)")
    mk.add_argument("--biometrics", help="Aligned biometrics")
    mk.add_argument("--tag", action="append", default=[], help="Tag (repeatable)")

    hl = append_sub.add_parser("health", help="Append an Apple Health snapshot")
    hl.add_argument("summary", help="Objective health snapshot summary")
    hl.add_argument("--time", help="ISO timestamp (default: now)")
    hl.add_argument("--tag", action="append", default=[], help="Tag (repeatable)")

    cr = append_sub.add_parser("correction", help="Append a [更正] correction entry")
    cr.add_argument("--target", required=True, help="Target timestamp or reference")
    cr.add_argument("note", help="Correction note")
    cr.add_argument("--time", help="ISO timestamp (default: now)")
    cr.add_argument("--tag", action="append", default=[], help="Tag (repeatable)")

    # query
    q = sub.add_parser("query", help="Search daily logs with citations")
    q.add_argument("--date", help="Exact date YYYY-MM-DD")
    q.add_argument("--from", dest="start_date", help="Start date YYYY-MM-DD")
    q.add_argument("--to", dest="end_date", help="End date YYYY-MM-DD")
    q.add_argument("--type", dest="entry_types", action="append", help="Entry type filter")
    q.add_argument("--speaker", help="Speaker ID or mapped display name")
    q.add_argument("--tag", help="Tag filter (with or without #)")
    q.add_argument("--keyword", help="Case-insensitive keyword filter")
    q.add_argument(
        "--include-private",
        action="store_true",
        help="Include #private entries (local-only; excluded by default)",
    )
    q.add_argument("--json", dest="as_json", action="store_true", help="Output JSON")

    # speaker
    spk = sub.add_parser("speaker", help="Manage local speaker ID display bindings")
    spk_sub = spk.add_subparsers(dest="speaker_cmd", required=True)
    spk_label = spk_sub.add_parser("label", help="Bind a display name to a speaker ID")
    spk_label.add_argument("speaker_id", help="Anonymous ID (e.g. SPK_003)")
    spk_label.add_argument("name", help="Local display name (e.g. 老板)")
    spk_label.add_argument("--note", default="", help="Optional note")
    spk_sub.add_parser("list", help="List bound speaker IDs")

    # backup
    bk = sub.add_parser("backup", help="Commit current data/ snapshot to local Git")
    bk.add_argument("-m", "--message", help="Optional commit message")

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    data_dir = Path(args.data_dir)

    if args.command == "init":
        created = DataGitBackup(data_dir).init_repo()
        status = "Initialized" if created else "Already initialized"
        print(f"{status}: {data_dir.resolve()}")
        return 0

    if args.command == "append":
        store = AppendOnlyLogStore(data_dir)
        if args.kind == "speech":
            start = _parse_dt(args.start)
            end = _parse_dt(args.end) if args.end else start
            path = store.append_speech(
                start=start,
                end=end,
                text=args.text,
                speaker_id=args.speaker,
                audio_ref=args.audio_ref,
                biometrics=args.biometrics,
                tags=args.tag,
            )
        elif args.kind == "ambient":
            start = _parse_dt(args.start)
            end = _parse_dt(args.end) if args.end else start
            path = store.append_ambient(
                start=start,
                end=end,
                description=args.description,
                audio_ref=args.audio_ref,
                biometrics=args.biometrics,
                tags=args.tag,
            )
        elif args.kind == "marker":
            path = store.append_marker(
                timestamp=_parse_dt(args.time),
                label=args.label,
                biometrics=args.biometrics,
                tags=args.tag,
            )
        elif args.kind == "health":
            path = store.append_health(
                timestamp=_parse_dt(args.time),
                summary=args.summary,
                tags=args.tag,
            )
        elif args.kind == "correction":
            path = store.append_correction(
                timestamp=_parse_dt(args.time),
                target_ref=args.target,
                note=args.note,
                tags=args.tag,
            )
        else:
            parser.error(f"Unknown append kind: {args.kind}")
        print(f"Appended to {path}")
        return 0

    if args.command == "query":
        engine = LogQueryEngine(data_dir)
        entries = engine.query(
            date=args.date,
            start_date=args.start_date,
            end_date=args.end_date,
            entry_types=args.entry_types,
            speaker=args.speaker,
            tag=args.tag,
            keyword=args.keyword,
            include_private=args.include_private,
        )
        if args.as_json:
            print(json.dumps([e.to_dict() for e in entries], ensure_ascii=False, indent=2))
            return 0
        if not entries:
            print("未查到符合条件的记录。")
            return 0
        for e in entries:
            spk = f" [{e.speaker_display}]" if e.speaker_display else ""
            print(f"[{e.citation()}] [{e.timestamp}] `{e.entry_type}`{spk} {e.header_text}".rstrip())
            if e.body:
                for line in e.body.splitlines():
                    print(f"  > {line}")
        return 0

    if args.command == "speaker":
        directory = SpeakerDirectory(data_dir)
        if args.speaker_cmd == "label":
            directory.bind_name(args.speaker_id, args.name, note=args.note)
            print(f"Bound {args.speaker_id} -> {args.name}")
            return 0
        if args.speaker_cmd == "list":
            print(json.dumps(directory.load(), ensure_ascii=False, indent=2))
            return 0

    if args.command == "backup":
        committed = DataGitBackup(data_dir).commit_snapshot(message=args.message)
        print("Committed new backup snapshot." if committed else "No changes to backup.")
        return 0

    return 1


if __name__ == "__main__":
    sys.exit(main())
