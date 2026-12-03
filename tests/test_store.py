"""Unit tests for the append-only log store, query engine, speaker directory, and Git backup."""

from __future__ import annotations

from datetime import datetime
import json
from pathlib import Path
import subprocess

from pipeline.store.backup import DataGitBackup
from pipeline.store.cli import main as cli_main
from pipeline.store.query import LogQueryEngine, SpeakerDirectory
from pipeline.store.writer import AppendOnlyLogStore


def test_append_only_preserves_exact_prefix(tmp_path: Path) -> None:
    store = AppendOnlyLogStore(tmp_path)

    p1 = store.append_health(
        timestamp=datetime(2026, 11, 28, 8, 15, 0),
        summary="睡眠 7h 12m｜静息心率 58 bpm｜HRV 64 ms",
    )
    first_bytes = p1.read_bytes()

    p2 = store.append_ambient(
        start=datetime(2026, 11, 28, 9, 30, 0),
        end=datetime(2026, 11, 28, 9, 35, 0),
        description="安静室内（平均 -42 dBFS，键盘敲击）",
        audio_ref="raw/2026-11-28/20261128T093000+0800.m4a",
        biometrics="HR 70 bpm",
    )
    assert p1 == p2
    second_bytes = p2.read_bytes()
    assert second_bytes.startswith(first_bytes)
    assert len(second_bytes) > len(first_bytes)

    store.append_speech(
        start=datetime(2026, 11, 28, 9, 32, 10),
        end=datetime(2026, 11, 28, 9, 33, 45),
        speaker_id="我",
        text="早上起来左肩有点酸。",
        audio_ref="raw/2026-11-28/20261128T093000+0800.m4a#130s-225s",
        biometrics="HR 72 bpm",
        tags=["身体不适"],
    )
    store.append_marker(
        timestamp=datetime(2026, 11, 28, 14, 15, 2),
        label="胸口有点闷",
        biometrics="HR 104 bpm",
        tags=["身体不适"],
    )
    store.append_correction(
        timestamp=datetime(2026, 11, 28, 21, 10, 0),
        target_ref="09:32:10",
        note="昨晚做了 30 个俯卧撑，左肩酸痛可能是运动导致。",
    )

    final_bytes = p1.read_bytes()
    assert final_bytes.startswith(second_bytes)
    content = final_bytes.decode("utf-8")
    assert "`[更正]` 针对 09:32:10：" in content
    assert content.count("# 2026-11-28") == 1


def test_query_privacy_and_dynamic_speaker_binding(tmp_path: Path) -> None:
    store = AppendOnlyLogStore(tmp_path)
    store.append_speech(
        start=datetime(2026, 11, 28, 14, 14, 20),
        end=datetime(2026, 11, 28, 14, 15, 10),
        speaker_id="SPK_003",
        text="Q4 排期需要再压缩一周。",
        biometrics="HR 96 bpm",
        tags=["会议"],
    )
    store.append_speech(
        start=datetime(2026, 11, 28, 20, 0, 0),
        end=datetime(2026, 11, 28, 20, 0, 30),
        speaker_id="我",
        text="银行卡密码和私人想法记录。",
        tags=["private", "随记"],
    )

    log_file = store.log_path("2026-11-28")
    raw_before = log_file.read_bytes()

    engine = LogQueryEngine(tmp_path)

    # By default #private entries are strictly excluded
    public_entries = engine.query(date="2026-11-28")
    assert len(public_entries) == 1
    assert public_entries[0].speaker_id == "SPK_003"
    assert public_entries[0].speaker_display == "SPK_003"
    assert public_entries[0].citation().startswith("logs/2026-11-28.md#L")

    # Explicit local-only opt-in returns private entries
    all_entries = engine.query(date="2026-11-28", include_private=True)
    assert len(all_entries) == 2
    assert any(e.is_private for e in all_entries)

    # Binding a speaker name does NOT mutate historical logs
    SpeakerDirectory(tmp_path).bind_name("SPK_003", "老板", note="研发负责人")
    assert log_file.read_bytes() == raw_before

    by_name = engine.query(speaker="老板")
    assert len(by_name) == 1
    assert by_name[0].speaker_id == "SPK_003"
    assert by_name[0].speaker_display == "老板"
    assert "排期" in by_name[0].body


def test_data_git_backup_ignores_audio_and_is_idempotent(tmp_path: Path) -> None:
    data_dir = tmp_path / "data"
    backup = DataGitBackup(data_dir)

    assert backup.init_repo() is True
    assert backup.init_repo() is False

    # Create a large fake audio file and a real Markdown log
    audio_dir = data_dir / "raw" / "2026-11-28"
    audio_dir.mkdir(parents=True, exist_ok=True)
    (audio_dir / "20261128T093000+0800.m4a").write_bytes(b"fake-m4a-binary")

    store = AppendOnlyLogStore(data_dir)
    store.append_marker(
        timestamp=datetime(2026, 11, 28, 10, 0, 0),
        label="测试打点",
    )

    assert backup.commit_snapshot(message="test snapshot") is True
    assert backup.commit_snapshot() is False

    tracked = subprocess.run(
        ["git", "ls-files"],
        cwd=data_dir,
        check=True,
        capture_output=True,
        text=True,
    ).stdout.splitlines()
    assert "logs/2026-11-28.md" in tracked
    assert not any(f.endswith(".m4a") for f in tracked)


def test_cli_end_to_end(tmp_path: Path, capsys) -> None:
    data_dir = str(tmp_path / "data")
    assert cli_main(["--data-dir", data_dir, "init"]) == 0
    assert (
        cli_main(
            [
                "--data-dir",
                data_dir,
                "append",
                "speech",
                "今天下午开会有点累",
                "--speaker",
                "SPK_001",
                "--start",
                "2026-11-28T15:00:00",
                "--end",
                "2026-11-28T15:00:20",
                "--biometrics",
                "HR 88 bpm",
                "--tag",
                "会议",
            ]
        )
        == 0
    )
    assert cli_main(["--data-dir", data_dir, "speaker", "label", "SPK_001", "同事甲"]) == 0
    capsys.readouterr()

    assert (
        cli_main(
            [
                "--data-dir",
                data_dir,
                "query",
                "--speaker",
                "同事甲",
                "--tag",
                "会议",
                "--json",
            ]
        )
        == 0
    )
    out = capsys.readouterr().out
    rows = json.loads(out)
    assert len(rows) == 1
    assert rows[0]["speaker_id"] == "SPK_001"
    assert rows[0]["speaker_display"] == "同事甲"
    assert rows[0]["citation"].startswith("logs/2026-11-28.md#L")

    assert cli_main(["--data-dir", data_dir, "backup"]) == 0
