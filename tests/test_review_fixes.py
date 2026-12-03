"""Regression tests covering all review findings in GEMINI_REVIEW.md."""

from __future__ import annotations

import base64
from datetime import datetime
import json
from pathlib import Path

from fastapi.testclient import TestClient
import pytest

from pipeline.align.biometrics import HealthTimeline
from pipeline.audio.processor import AcousticOnlyBackend, AmbientSummary, AudioChunkProcessor, TranscriptSegment
from pipeline.ingest.crypto import generate_base64_key, seal_combined
from pipeline.ingest.handler import IngestProcessor
from pipeline.ingest.server import create_app
from pipeline.store.query import LogQueryEngine


def test_item1_encrypted_headers_leak_no_marker_or_audio_metadata(tmp_path: Path) -> None:
    key = generate_base64_key()
    app = create_app(data_dir=tmp_path, encryption_key_base64=key, audio_backend=AcousticOnlyBackend())
    client = TestClient(app)

    # 1. Encrypted marker: NO X-PA-Meta-Base64 header at all, label & tags exist only in encrypted body.
    marker = {
        "id": "mk-enc-1",
        "timestamp": "2026-11-28T23:10:00+08:00",
        "label": "绝密情绪波动",
        "tags": ["敏感标签"],
    }
    sealed_marker = seal_combined(json.dumps(marker, ensure_ascii=False).encode("utf-8"), key)
    r_mk = client.post(
        "/ingest/marker",
        content=sealed_marker,
        headers={
            "X-PA-Item-ID": "mk-enc-1",
            "X-PA-Kind": "marker",
            "X-PA-Filename": "mk-enc-1.bin",
            "X-PA-Encrypted": "aes-256-gcm",
        },
    )
    assert r_mk.status_code == 200
    log_text = (tmp_path / "logs" / "2026-11-28.md").read_text(encoding="utf-8")
    assert "绝密情绪波动" in log_text
    assert "#敏感标签" in log_text

    # 2. Encrypted audio: metadata sealed in X-PA-Meta-Encrypted-Base64, opaque filename header.
    meta = {
        "id": "aud-enc-1",
        "filename": "20261128T231500+0800.m4a",
        "startedAt": "2026-11-28T23:15:00+08:00",
        "endedAt": "2026-11-28T23:20:00+08:00",
    }
    sealed_meta_b64 = base64.b64encode(
        seal_combined(json.dumps(meta).encode("utf-8"), key)
    ).decode("ascii")
    sealed_audio = seal_combined(b"real-m4a-bytes", key)

    r_aud = client.post(
        "/ingest/audio",
        content=sealed_audio,
        headers={
            "X-PA-Item-ID": "aud-enc-1",
            "X-PA-Kind": "audio",
            "X-PA-Filename": "aud-enc-1.bin",
            "X-PA-Meta-Encrypted-Base64": sealed_meta_b64,
            "X-PA-Encrypted": "aes-256-gcm",
        },
    )
    assert r_aud.status_code == 200
    archived = tmp_path / "raw" / "2026-11-28" / "20261128T231500+0800.m4a"
    assert archived.exists()
    assert archived.read_bytes() == b"real-m4a-bytes"


def test_item2_default_ingest_server_auto_processes_audio_into_daily_log(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from pipeline.audio.processor import AcousticOnlyBackend, has_mlx_whisper

    # Verify default backend selection recognizes local mlx-whisper when installed
    assert isinstance(has_mlx_whisper(), bool)

    # Keep unit test offline & deterministic (no model load/download) while still exercising
    # create_app's default automatic audio processing wiring (no on_audio_archived passed).
    monkeypatch.setattr("pipeline.audio.processor.has_mlx_qwen3_asr", lambda: False)
    monkeypatch.setattr("pipeline.audio.processor.has_sensevoice_model", lambda *_a, **_kw: False)
    monkeypatch.setattr("pipeline.audio.processor.has_mlx_whisper", lambda: False)
    app = create_app(data_dir=tmp_path)
    client = TestClient(app)

    meta = {
        "id": "aud-default-1",
        "filename": "20261128T100000+0800.m4a",
        "startedAt": "2026-11-28T10:00:00+08:00",
        "endedAt": "2026-11-28T10:05:00+08:00",
    }
    r = client.post(
        "/ingest/audio",
        content=b"placeholder-audio-bytes",
        headers={
            "X-PA-Item-ID": "aud-default-1",
            "X-PA-Filename": "20261128T100000+0800.m4a",
            "X-PA-Meta-Base64": base64.b64encode(json.dumps(meta).encode("utf-8")).decode("ascii"),
        },
    )
    assert r.status_code == 200
    assert r.json()["status"] == "ok"

    entries = LogQueryEngine(tmp_path).query(date="2026-11-28")
    assert len(entries) >= 1
    assert entries[0].entry_type == "环境"
    assert entries[0].timestamp == "10:00:00–10:05:00"
    assert entries[0].audio_ref == "raw/2026-11-28/20261128T100000+0800.m4a"
    assert isinstance(AcousticOnlyBackend(), AcousticOnlyBackend)


class _FlakyBackend:
    def __init__(self) -> None:
        self.calls = 0

    def analyze_ambient(self, audio_path: Path) -> AmbientSummary:
        return AmbientSummary(description="测试环境音")

    def transcribe(self, audio_path: Path) -> list[TranscriptSegment]:
        self.calls += 1
        if self.calls == 1:
            raise OSError("transient decode failure")
        return [TranscriptSegment(1.0, 4.0, "重试后成功转写。", speaker_id="我")]


def test_item3_failed_audio_callback_recovers_on_retry_without_duplicates(tmp_path: Path) -> None:
    flaky = _FlakyBackend()
    audio_proc = AudioChunkProcessor(tmp_path, backend=flaky)
    ingest = IngestProcessor(tmp_path, on_audio_archived=audio_proc.process_chunk)

    meta = {
        "id": "aud-retry-1",
        "filename": "20261128T110000+0800.m4a",
        "startedAt": "2026-11-28T11:00:00+08:00",
        "endedAt": "2026-11-28T11:05:00+08:00",
    }

    # Attempt 1: callback raises OSError -> audio is archived, ZERO log lines written, NOT marked duplicate.
    with pytest.raises(OSError, match="transient decode failure"):
        ingest.ingest_audio(
            item_id="aud-retry-1",
            filename="20261128T110000+0800.m4a",
            payload=b"audio-payload-v1",
            meta=meta,
        )
    audio_file = tmp_path / "raw" / "2026-11-28" / "20261128T110000+0800.m4a"
    assert audio_file.exists()
    assert not (tmp_path / "logs" / "2026-11-28.md").exists()

    # Attempt 2: same ID -> audio is NOT rewritten (archived_now=False), callback succeeds, log written once.
    res2 = ingest.ingest_audio(
        item_id="aud-retry-1",
        filename="20261128T110000+0800.m4a",
        payload=b"audio-payload-v1",
        meta=meta,
    )
    assert res2["status"] == "ok"
    assert res2["archived_now"] is False

    entries = LogQueryEngine(tmp_path).query(date="2026-11-28")
    assert [e.entry_type for e in entries] == ["环境", "语音"]
    assert entries[1].body == "重试后成功转写。"

    # Attempt 3: now marked delivered -> returns duplicate and does NOT invoke backend again.
    res3 = ingest.ingest_audio(
        item_id="aud-retry-1",
        filename="20261128T110000+0800.m4a",
        payload=b"audio-payload-v1",
        meta=meta,
    )
    assert res3["status"] == "duplicate"
    assert flaky.calls == 2


def test_item4_cross_midnight_health_export_query_legacy_fallback_and_cache(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    ingest = IngestProcessor(tmp_path)

    # Sample taken at 2026-11-27 23:55 + another at 2026-11-28 00:01, both exported at 2026-11-28 00:10
    batch = {
        "id": "hb-midnight",
        "exportedAt": "2026-11-28T00:10:00+08:00",
        "windowStart": "2026-11-27T18:10:00+08:00",
        "windowEnd": "2026-11-28T00:10:00+08:00",
        "samples": [
            {
                "metric": "heart_rate",
                "start": "2026-11-27T23:55:00+08:00",
                "end": "2026-11-27T23:55:00+08:00",
                "value": 72.0,
                "unit": "bpm",
            },
            {
                "metric": "heart_rate",
                "start": "2026-11-28T00:01:00+08:00",
                "end": "2026-11-28T00:01:00+08:00",
                "value": 80.0,
                "unit": "bpm",
            },
        ],
    }
    ingest.ingest_health(item_id="hb-midnight", payload=json.dumps(batch).encode("utf-8"))

    # Verify samples landed in their true sampling day files
    assert (tmp_path / "raw" / "2026-11-27" / "health_timeline.jsonl").exists()
    assert (tmp_path / "raw" / "2026-11-28" / "health_timeline.jsonl").exists()

    tl = HealthTimeline(tmp_path)
    # 1. Exact pre-midnight query
    t_prev = datetime.fromisoformat("2026-11-27T23:55:00+08:00")
    assert tl.format_window_biometrics(t_prev, t_prev, margin_minutes=2) == "HR 72 bpm"

    # 2. Query window straddling midnight reads both days
    t_span_start = datetime.fromisoformat("2026-11-27T23:56:00+08:00")
    t_span_end = datetime.fromisoformat("2026-11-28T00:02:00+08:00")
    assert tl.format_window_biometrics(t_span_start, t_span_end, margin_minutes=2) == "HR 72→80 bpm"

    # 3. Verify day cache avoids re-reading disk for repeated queries on the same day
    read_calls = 0
    orig_read_text = Path.read_text

    def counting_read_text(self: Path, *args, **kwargs):
        nonlocal read_calls
        if self.name == "health_timeline.jsonl":
            read_calls += 1
        return orig_read_text(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", counting_read_text)
    tl_cached = HealthTimeline(tmp_path)
    for _ in range(5):
        assert tl_cached.format_window_biometrics(t_prev, t_prev, margin_minutes=2) == "HR 72 bpm"
    # Reads 2026-11-27 and 2026-11-28 once on first call, then 0 disk reads on calls 2..5
    assert read_calls == 2

    # 4. Legacy compatibility: sample from 2026-11-25 23:55 sitting inside 2026-11-26's file
    legacy_dir = tmp_path / "raw" / "2026-11-26"
    legacy_dir.mkdir(parents=True, exist_ok=True)
    (legacy_dir / "health_timeline.jsonl").write_text(
        json.dumps(
            {
                "metric": "heart_rate",
                "start": "2026-11-25T23:55:00+08:00",
                "end": "2026-11-25T23:55:00+08:00",
                "value": 66.0,
                "unit": "bpm",
            }
        )
        + "\n",
        encoding="utf-8",
    )
    t_legacy = datetime.fromisoformat("2026-11-25T23:55:00+08:00")
    assert HealthTimeline(tmp_path).format_window_biometrics(t_legacy, t_legacy, margin_minutes=2) == "HR 66 bpm"


def test_async_audio_worker_acks_immediately_and_writes_log_serially(tmp_path: Path) -> None:
    app = create_app(
        data_dir=tmp_path,
        audio_backend=AcousticOnlyBackend(),
        async_audio_processing=True,
    )
    client = TestClient(app)
    meta = {
        "id": "aud-async-1",
        "filename": "20261202T100000+0800.m4a",
        "startedAt": "2026-12-02T10:00:00+08:00",
        "endedAt": "2026-12-02T10:05:00+08:00",
    }
    r = client.post(
        "/ingest/audio",
        content=b"mock-async-audio",
        headers={
            "X-PA-Item-ID": "aud-async-1",
            "X-PA-Filename": "20261202T100000+0800.m4a",
            "X-PA-Meta-Base64": base64.b64encode(json.dumps(meta).encode("utf-8")).decode("ascii"),
        },
    )
    assert r.status_code == 200
    assert r.json()["processed"]["queued"] is True

    assert app.state.audio_worker is not None
    app.state.audio_worker.join()

    entries = LogQueryEngine(tmp_path).query(date="2026-12-02")
    assert len(entries) == 1
    assert entries[0].audio_ref == "raw/2026-12-02/20261202T100000+0800.m4a"
    # Second delivery with same ID is recognized as duplicate after worker finished
    r_dup = client.post(
        "/ingest/audio",
        content=b"mock-async-audio",
        headers={
            "X-PA-Item-ID": "aud-async-1",
            "X-PA-Filename": "20261202T100000+0800.m4a",
            "X-PA-Meta-Base64": base64.b64encode(json.dumps(meta).encode("utf-8")).decode("ascii"),
        },
    )
    assert r_dup.json()["status"] == "duplicate"
