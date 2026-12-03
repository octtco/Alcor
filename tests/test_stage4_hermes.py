"""End-to-end integration tests for Stage 4: Hermes Agent skill scripts & citation verification."""

from __future__ import annotations

from datetime import datetime
import json
from pathlib import Path
import subprocess
import sys

from pipeline.store.backup import DataGitBackup
from pipeline.store.query import SpeakerDirectory
from pipeline.store.writer import AppendOnlyLogStore

REPO_ROOT = Path(__file__).resolve().parent.parent
SAFE_QUERY_SCRIPT = REPO_ROOT / "hermes/skills/honest-logger/scripts/safe_query.py"
REVIEW_HELPER_SCRIPT = REPO_ROOT / "hermes/skills/honest-logger/scripts/review_helper.py"


def _seed_sample_day(data_dir: Path) -> None:
    DataGitBackup(data_dir).init_repo()
    store = AppendOnlyLogStore(data_dir)
    store.append_health(
        timestamp=datetime(2026, 11, 28, 8, 15, 0),
        summary="睡眠 7h 10m｜静息心率 58 bpm｜HRV 64 ms",
    )
    store.append_speech(
        start=datetime(2026, 11, 28, 14, 14, 20),
        end=datetime(2026, 11, 28, 14, 15, 10),
        speaker_id="SPK_001",
        text="王总说 Q4 排期要压缩一周，联系 13900001111。",
        biometrics="HR 104 bpm",
        tags=["会议"],
    )
    store.append_speech(
        start=datetime(2026, 11, 28, 14, 16, 0),
        end=datetime(2026, 11, 28, 14, 16, 20),
        speaker_id="SPK_002",
        text="测试环境我这边来协调。",
        biometrics="HR 92 bpm",
        tags=["会议"],
    )
    store.append_speech(
        start=datetime(2026, 11, 28, 22, 0, 0),
        end=datetime(2026, 11, 28, 22, 0, 30),
        speaker_id="我",
        text="绝密私人想法不可出站。",
        tags=["private"],
    )
    SpeakerDirectory(data_dir).bind_name("SPK_001", "王总")


def test_hermes_end_to_end_safe_query_and_review_archival(tmp_path: Path) -> None:
    data_dir = tmp_path / "data"
    _seed_sample_day(data_dir)

    # 1. Hermes calls safe_query.py -> #private dropped, PII redacted, unnamed SPK_002 surfaced
    proc = subprocess.run(
        [sys.executable, str(SAFE_QUERY_SCRIPT), "--data-dir", str(data_dir), "--date", "2026-11-28"],
        check=True,
        capture_output=True,
        text=True,
    )
    payload = json.loads(proc.stdout)
    assert payload["found"] == 3  # health + SPK_001 + SPK_002 (#private excluded)
    assert payload["unnamed_speakers"] == {"SPK_002": 1}

    raw_json = proc.stdout
    assert "绝密私人想法" not in raw_json
    assert "王总" not in raw_json
    assert "13900001111" not in raw_json

    speech_entry = next(e for e in payload["entries"] if e["type"] == "语音" and e["speaker"] != "SPK_002")
    cite = speech_entry["citation"]
    boss_alias = speech_entry["speaker"]
    assert boss_alias.startswith("[人_")

    # 2. Fabricated citation must be rejected by review_helper.py in strict mode
    bad_draft = tmp_path / "bad_draft.md"
    bad_draft.write_text(
        "# 2026-11-28 复盘\n- 瞎编的结论（logs/2026-11-28.md#L999-L1005）\n",
        encoding="utf-8",
    )
    bad_proc = subprocess.run(
        [
            sys.executable,
            str(REVIEW_HELPER_SCRIPT),
            "--data-dir",
            str(data_dir),
            "--kind",
            "daily",
            "--label",
            "2026-11-28",
            "--input",
            str(bad_draft),
        ],
        capture_output=True,
        text=True,
    )
    assert bad_proc.returncode == 2
    assert "logs/2026-11-28.md#L999-L1005" in bad_proc.stderr

    # 3. Valid cloud review with pseudonyms & real citation -> verified, re-hydrated locally, backed up
    good_draft = tmp_path / "good_draft.md"
    good_draft.write_text(
        f"# 2026-11-28 诚实复盘\n\n"
        f"- 下午会议中 {boss_alias} 提出压缩 Q4 排期，同期心率 104 bpm（{cite}）。\n"
        f"- 今日出现未命名声纹 `SPK_002`（1 次），是否需要为其命名？\n",
        encoding="utf-8",
    )
    good_proc = subprocess.run(
        [
            sys.executable,
            str(REVIEW_HELPER_SCRIPT),
            "--data-dir",
            str(data_dir),
            "--kind",
            "daily",
            "--label",
            "2026-11-28",
            "--input",
            str(good_draft),
            "--backup",
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    res = json.loads(good_proc.stdout)
    assert res["valid_citations"] == 1
    assert res["invalid_citations"] == []
    assert res["git_committed"] is True

    saved_review = (data_dir / "reviews" / "daily-2026-11-28.md").read_text(encoding="utf-8")
    assert "王总" in saved_review
    assert boss_alias not in saved_review
    assert cite in saved_review
