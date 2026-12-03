"""End-to-end unit tests for Stage 3: ingest, R2 relay, passive voiceprints, alignment, and 3-tier privacy."""

from __future__ import annotations

import base64
from datetime import datetime
import io
import json
from pathlib import Path

from fastapi.testclient import TestClient
import pytest

from pipeline.audio.processor import AcousticOnlyBackend, AmbientSummary, AudioChunkProcessor, TranscriptSegment
from pipeline.audio.voiceprints import VoiceprintStore
from pipeline.ingest.crypto import generate_base64_key, open_combined, seal_combined
from pipeline.ingest.handler import IngestProcessor
from pipeline.ingest.r2_relay import R2RelayWorker
from pipeline.ingest.server import create_app
from pipeline.privacy.cli import main as privacy_cli_main
from pipeline.privacy.redactor import EntitySpan, RedactionGateway
from pipeline.store.query import LogQueryEngine, SpeakerDirectory
from pipeline.store.writer import AppendOnlyLogStore


def test_aes_gcm_combined_roundtrip_and_tamper_detection() -> None:
    key = generate_base64_key()
    wrong_key = generate_base64_key()
    plaintext = b"raw-ambient-audio-bytes-123456"

    sealed = seal_combined(plaintext, key)
    assert len(sealed) == 12 + len(plaintext) + 16
    assert open_combined(sealed, key) == plaintext

    with pytest.raises(Exception):
        open_combined(sealed, wrong_key)


def test_ingest_server_auth_encryption_health_and_marker_alignment(tmp_path: Path) -> None:
    key = generate_base64_key()
    token = "super-secret-token"
    app = create_app(
        data_dir=tmp_path,
        bearer_token=token,
        encryption_key_base64=key,
        audio_backend=AcousticOnlyBackend(),
    )
    client = TestClient(app)

    # 1. Missing/invalid auth rejected
    resp = client.post("/ingest/marker", content=b"{}")
    assert resp.status_code == 401
    resp = client.post("/ingest/marker", content=b"{}", headers={"Authorization": "Bearer wrong"})
    assert resp.status_code == 403

    auth_headers = {"Authorization": f"Bearer {token}"}

    # 2. Ingest Apple Health batch first
    health_batch = {
        "id": "hb-1",
        "exportedAt": "2026-11-28T14:20:00+08:00",
        "windowStart": "2026-11-28T08:00:00+08:00",
        "windowEnd": "2026-11-28T14:20:00+08:00",
        "samples": [
            {
                "metric": "heart_rate",
                "start": "2026-11-28T14:14:00+08:00",
                "end": "2026-11-28T14:14:00+08:00",
                "value": 96.0,
                "unit": "bpm",
            },
            {
                "metric": "heart_rate",
                "start": "2026-11-28T14:15:30+08:00",
                "end": "2026-11-28T14:15:30+08:00",
                "value": 108.0,
                "unit": "bpm",
            },
            {
                "metric": "hrv_sdnn",
                "start": "2026-11-28T14:15:00+08:00",
                "end": "2026-11-28T14:15:00+08:00",
                "value": 42.0,
                "unit": "ms",
            },
        ],
    }
    r_health = client.post(
        "/ingest/health",
        content=json.dumps(health_batch).encode("utf-8"),
        headers={**auth_headers, "X-PA-Item-ID": "hb-1"},
    )
    assert r_health.status_code == 200
    assert r_health.json()["samples"] == 3

    # 3. Ingest wrist marker -> auto-aligned with HR 96->108 bpm & HRV 42 ms
    marker = {
        "id": "mk-1",
        "timestamp": "2026-11-28T14:15:02+08:00",
        "label": "开会胸闷",
        "tags": ["身体不适"],
    }
    r_mk = client.post(
        "/ingest/marker",
        content=json.dumps(marker).encode("utf-8"),
        headers={**auth_headers, "X-PA-Item-ID": "mk-1"},
    )
    assert r_mk.status_code == 200

    # 4. Ingest AES-256-GCM encrypted audio chunk + verify idempotency on retry
    raw_audio = b"ftypM4A-mock-ambient-audio"
    meta = {
        "id": "aud-1",
        "filename": "20261128T141000+0800.m4a",
        "startedAt": "2026-11-28T14:10:00+08:00",
        "endedAt": "2026-11-28T14:15:00+08:00",
    }
    audio_headers = {
        **auth_headers,
        "X-PA-Item-ID": "aud-1",
        "X-PA-Filename": "20261128T141000+0800.m4a",
        "X-PA-Meta-Base64": base64.b64encode(json.dumps(meta).encode("utf-8")).decode("ascii"),
        "X-PA-Encrypted": "aes-256-gcm",
    }
    r_aud = client.post("/ingest/audio", content=seal_combined(raw_audio, key), headers=audio_headers)
    assert r_aud.status_code == 200
    assert (tmp_path / "raw" / "2026-11-28" / "20261128T141000+0800.m4a").read_bytes() == raw_audio

    # Duplicate retry returns duplicate without overwriting
    r_dup = client.post("/ingest/audio", content=seal_combined(raw_audio, key), headers=audio_headers)
    assert r_dup.json()["status"] == "duplicate"

    log_text = (tmp_path / "logs" / "2026-11-28.md").read_text(encoding="utf-8")
    assert "开会胸闷" in log_text
    assert "HR 96→108 bpm" in log_text
    assert "HRV 42 ms" in log_text


class _FakeS3:
    def __init__(self) -> None:
        self.objects: dict[str, tuple[bytes, dict[str, str]]] = {}

    def put(self, key: str, body: bytes, metadata: dict[str, str]) -> None:
        self.objects[key] = (body, metadata)

    def list_objects_v2(self, *, Bucket: str, Prefix: str = "") -> dict[str, object]:
        return {"Contents": [{"Key": k} for k in sorted(self.objects) if k.startswith(Prefix)]}

    def get_object(self, *, Bucket: str, Key: str) -> dict[str, object]:
        body, meta = self.objects[Key]
        return {"Body": io.BytesIO(body), "Metadata": meta}

    def delete_object(self, *, Bucket: str, Key: str) -> dict[str, object]:
        self.objects.pop(Key, None)
        return {"Deleted": True}


def test_r2_relay_pulls_decrypts_and_burns_after_reading(tmp_path: Path) -> None:
    key = generate_base64_key()
    fake_s3 = _FakeS3()
    marker_payload = json.dumps(
        {"id": "r2-mk-1", "timestamp": "2026-11-28T16:00:00+08:00", "label": "通勤打点", "tags": ["通勤"]}
    ).encode("utf-8")
    fake_s3.put(
        "inbox/r2-mk-1.json",
        seal_combined(marker_payload, key),
        {"pa-kind": "marker", "pa-item-id": "r2-mk-1", "pa-encrypted": "aes-256-gcm"},
    )

    worker = R2RelayWorker(
        s3_client=fake_s3,
        bucket="personal-agent-inbox",
        processor=IngestProcessor(tmp_path),
        encryption_key_base64=key,
        delete_after_pull=True,
    )
    results = worker.pull_once()
    assert len(results) == 1
    assert results[0]["deleted"] is True
    assert fake_s3.objects == {}  # Burned after local write
    assert "通勤打点" in (tmp_path / "logs" / "2026-11-28.md").read_text(encoding="utf-8")


class _StubAudioBackend:
    def __init__(self, segments: list[TranscriptSegment]) -> None:
        self._segments = segments

    def analyze_ambient(self, audio_path: Path) -> AmbientSummary:
        return AmbientSummary(description="会议室环境（平均 -36 dBFS，多人交谈）")

    def transcribe(self, audio_path: Path) -> list[TranscriptSegment]:
        return self._segments


def test_passive_voiceprint_clustering_across_chunks(tmp_path: Path) -> None:
    vp = VoiceprintStore(tmp_path, similarity_threshold=0.80)
    vp.enroll_self([1.0, 0.0, 0.0])

    # Chunk 1: self + unknown boss (auto-enrolled as SPK_001)
    chunk1 = tmp_path / "raw" / "2026-11-28" / "20261128T140000+0800.m4a"
    chunk1.parent.mkdir(parents=True, exist_ok=True)
    chunk1.write_bytes(b"chunk-1")

    proc1 = AudioChunkProcessor(
        tmp_path,
        backend=_StubAudioBackend(
            [
                TranscriptSegment(10.0, 20.0, "我先同步一下本周进度。", embedding=(0.99, 0.05, 0.0)),
                TranscriptSegment(22.0, 35.0, "Q4 排期要再往前拉一周。", embedding=(0.0, 1.0, 0.0)),
            ]
        ),
        voiceprints=vp,
    )
    proc1.process_chunk(
        chunk1,
        {"startedAt": "2026-11-28T14:00:00+08:00", "endedAt": "2026-11-28T14:05:00+08:00"},
    )

    # Chunk 2: same boss (slightly noisy vector -> still SPK_001) + new coworker (SPK_002)
    chunk2 = tmp_path / "raw" / "2026-11-28" / "20261128T140500+0800.m4a"
    chunk2.write_bytes(b"chunk-2")
    proc2 = AudioChunkProcessor(
        tmp_path,
        backend=_StubAudioBackend(
            [
                TranscriptSegment(5.0, 15.0, "下周一之前给我风险清单。", embedding=(0.05, 0.98, 0.02)),
                TranscriptSegment(18.0, 25.0, "测试环境这边我来配合。", embedding=(0.0, 0.0, 1.0)),
            ]
        ),
        voiceprints=vp,
    )
    proc2.process_chunk(
        chunk2,
        {"startedAt": "2026-11-28T14:05:00+08:00", "endedAt": "2026-11-28T14:10:00+08:00"},
    )

    entries = LogQueryEngine(tmp_path).query(date="2026-11-28", entry_types=["语音"])
    assert [e.speaker_id for e in entries] == ["我", "SPK_001", "SPK_001", "SPK_002"]


class _StubTier2Scanner:
    def scan(self, text: str) -> list[EntitySpan]:
        spans: list[EntitySpan] = []
        if "协和医院" in text:
            spans.append(EntitySpan(text="协和医院", category="places"))
        return spans


def test_three_tier_privacy_redaction_and_local_rehydration(tmp_path: Path, capsys) -> None:
    store = AppendOnlyLogStore(tmp_path)
    store.append_speech(
        start=datetime(2026, 11, 28, 10, 0, 0),
        end=datetime(2026, 11, 28, 10, 1, 0),
        speaker_id="SPK_001",
        text="王总让李明明天去协和医院复查，联系 13812345678 或 test@example.com。",
        tags=["健康"],
    )
    store.append_speech(
        start=datetime(2026, 11, 28, 22, 0, 0),
        end=datetime(2026, 11, 28, 22, 0, 30),
        speaker_id="我",
        text="绝对私密内容不应出站。",
        tags=["private"],
    )

    SpeakerDirectory(tmp_path).bind_name("SPK_001", "王总")
    gateway = RedactionGateway(tmp_path, tier2_scanner=_StubTier2Scanner())
    map_path = gateway.init_redaction_map()
    map_path.write_text("people:\n  - 李明\n", encoding="utf-8")

    entries = LogQueryEngine(tmp_path).query(date="2026-11-28", include_private=True)
    assert len(entries) == 2

    # Redact for outbound cloud LLM: #private must be dropped, PII & names pseudonymized
    safe = gateway.redact_entries(entries)
    assert len(safe) == 1
    body = safe[0]["body"]
    assert "王总" not in body
    assert "李明" not in body
    assert "协和医院" not in body
    assert "13812345678" not in body
    assert "test@example.com" not in body
    assert safe[0]["speaker"] != "王总"
    assert safe[0]["citation"].startswith("logs/2026-11-28.md#L")

    # Simulate cloud LLM response citing the pseudonyms & citation, then re-hydrate locally
    cloud_reply = (
        f"根据 {safe[0]['citation']}，{safe[0]['speaker']} 安排了 "
        f"{gateway.vault.get_or_create('李明', 'people')} 去 "
        f"{gateway.vault.get_or_create('协和医院', 'places')} 复查。"
    )
    restored = gateway.rehydrate_text(cloud_reply)
    assert "王总" in restored
    assert "李明" in restored
    assert "协和医院" in restored
    assert safe[0]["citation"] in restored

    # CLI smoke test
    assert privacy_cli_main(["--data-dir", str(tmp_path), "redact", "--date", "2026-11-28"]) == 0
    cli_out = capsys.readouterr().out
    assert "绝对私密内容" not in cli_out
    assert "13812345678" not in cli_out


def test_normalize_speech_clip_boosts_quiet_wrist_audio() -> None:
    import numpy as np
    from pipeline.audio.processor import normalize_speech_clip

    # Simulate quiet -30 dBFS speech with DC offset
    t = np.linspace(0.0, 1.0, 16_000, dtype=np.float32)
    quiet = 0.03 * np.sin(2.0 * np.pi * 220.0 * t) + 0.05
    normed = normalize_speech_clip(quiet)
    assert abs(float(np.mean(normed))) < 1e-4
    # 0.03 * 16.0 = 0.48 (capped at +24 dB gain)
    assert 0.45 <= float(np.max(np.abs(normed))) <= 0.72


def test_sensevoice_and_campplus_end_to_end(tmp_path: Path) -> None:
    from pipeline.audio.processor import (
        DEFAULT_SENSEVOICE_MODEL_DIR,
        SherpaSenseVoiceBackend,
        default_audio_backend,
        has_sensevoice_model,
    )
    from pipeline.audio.voiceprints import DEFAULT_SPEAKER_MODEL_PATH

    sample_wav = DEFAULT_SENSEVOICE_MODEL_DIR / "test_wavs" / "zh.wav"
    if not (has_sensevoice_model() and DEFAULT_SPEAKER_MODEL_PATH.is_file() and sample_wav.is_file()):
        pytest.skip("Local SenseVoice / CAM++ models not installed")

    backend, mode = default_audio_backend(engine="sensevoice", language="zh")
    assert mode == "sensevoice"
    assert isinstance(backend, SherpaSenseVoiceBackend)

    vp = VoiceprintStore(tmp_path, similarity_threshold=0.58)
    proc = AudioChunkProcessor(tmp_path, backend=backend, voiceprints=vp)
    res1 = proc.process_chunk(
        sample_wav,
        {"startedAt": "2026-11-30T10:00:00+08:00", "endedAt": "2026-11-30T10:00:10+08:00"},
    )
    assert res1["speech_segments"] >= 1

    # Second pass of same speaker should match SPK_001 rather than creating SPK_002
    res2 = proc.process_chunk(
        sample_wav,
        {"startedAt": "2026-11-30T10:01:00+08:00", "endedAt": "2026-11-30T10:01:10+08:00"},
    )
    assert res2["speech_segments"] >= 1

    entries = LogQueryEngine(tmp_path).query(date="2026-11-30", entry_types=["语音"])
    assert len(entries) >= 2
    assert all(e.speaker_id == "SPK_001" for e in entries)
    assert any("开饭" in e.body or "早上" in e.body for e in entries)


def test_chunk_level_diarization_prevents_singleton_bloat_and_consolidates(tmp_path: Path) -> None:
    vp = VoiceprintStore(tmp_path, similarity_threshold=0.60)
    chunk = tmp_path / "raw" / "2026-12-01" / "20261201T100000+0800.m4a"
    chunk.parent.mkdir(parents=True, exist_ok=True)
    chunk.write_bytes(b"mock")

    # 2 main speakers (>= 3s each) + 1 brief 1.0s stranger (< 3s -> should NOT enroll SPK_003)
    proc = AudioChunkProcessor(
        tmp_path,
        backend=_StubAudioBackend(
            [
                TranscriptSegment(0.0, 5.0, "第一句话。", embedding=(1.0, 0.0, 0.0), local_speaker=0, speaker_total_sec=10.0),
                TranscriptSegment(5.5, 10.5, "第二句话。", embedding=(0.0, 1.0, 0.0), local_speaker=1, speaker_total_sec=8.0),
                TranscriptSegment(11.0, 16.0, "第三句话。", embedding=(1.0, 0.0, 0.0), local_speaker=0, speaker_total_sec=10.0),
                TranscriptSegment(16.5, 17.5, "路过一句话。", embedding=(0.0, 0.0, 1.0), local_speaker=2, speaker_total_sec=1.0),
            ]
        ),
        voiceprints=vp,
        min_enroll_seconds=3.0,
    )
    proc.process_chunk(
        chunk,
        {"startedAt": "2026-12-01T10:00:00+08:00", "endedAt": "2026-12-01T10:05:00+08:00"},
    )
    entries = LogQueryEngine(tmp_path).query(date="2026-12-01", entry_types=["语音"])
    assert [e.speaker_id for e in entries] == ["SPK_001", "SPK_002", "SPK_001", "未知"]
    stored = json.loads((tmp_path / "profile" / "voiceprints" / "embeddings.json").read_text(encoding="utf-8"))
    assert sorted(stored.keys()) == ["SPK_001", "SPK_002"]

    # Consolidate drifting clusters
    stored["SPK_009"] = {"centroid": [0.99, 0.14, 0.0], "count": 1, "updated_at": "2026-12-01T00:00:00+00:00"}
    vp._save(stored)
    merged = vp.consolidate(merge_threshold=0.80)
    assert merged == {"SPK_009": "SPK_001"}
    assert "SPK_009" not in vp._load()

    # Over-split local clusters from the SAME person (e.g. near vs turned away) unify onto SPK_001
    chunk2 = tmp_path / "raw" / "2026-12-01" / "20261201T100500+0800.m4a"
    chunk2.write_bytes(b"mock2")
    proc2 = AudioChunkProcessor(
        tmp_path,
        backend=_StubAudioBackend(
            [
                TranscriptSegment(0.0, 5.0, "近处说话。", embedding=(0.98, 0.05, 0.0), local_speaker=0, speaker_total_sec=8.0),
                TranscriptSegment(6.0, 11.0, "转头说话。", embedding=(0.90, 0.15, 0.0), local_speaker=1, speaker_total_sec=6.0),
            ]
        ),
        voiceprints=vp,
        min_enroll_seconds=5.0,
    )
    proc2.process_chunk(
        chunk2,
        {"startedAt": "2026-12-01T10:05:00+08:00", "endedAt": "2026-12-01T10:10:00+08:00"},
    )
    entries2 = LogQueryEngine(tmp_path).query(date="2026-12-01", entry_types=["语音"])
    assert [e.speaker_id for e in entries2[-2:]] == ["SPK_001", "SPK_001"]


def test_soft_drc_lifts_quiet_far_field_speech_despite_loud_spike() -> None:
    import numpy as np
    from pipeline.audio.processor import normalize_speech_clip

    t = np.linspace(0.0, 2.0, 32_000, dtype=np.float32)
    # Quiet -36 dBFS voice + one loud -1 dBFS wrist knock
    clip = 0.015 * np.sin(2.0 * np.pi * 300.0 * t)
    clip[1000:1020] = 0.90
    drc = normalize_speech_clip(clip, target_rms=0.16, max_gain=32.0, soft_drc=True)
    # Quiet body of the signal should be boosted well above 0.10 despite the loud spike
    quiet_rms = float(np.sqrt(np.mean(np.square(drc[5000:25000]))))
    assert quiet_rms > 0.12


def test_qwen3_asr_and_pyannote_two_speaker_end_to_end(tmp_path: Path) -> None:
    import wave
    import numpy as np
    from pipeline.audio.processor import (
        DEFAULT_SENSEVOICE_MODEL_DIR,
        Qwen3ASRBackend,
        default_audio_backend,
        has_mlx_qwen3_asr,
    )
    from pipeline.audio.voiceprints import DEFAULT_DIARIZATION_SEG_MODEL_PATH, DEFAULT_SPEAKER_MODEL_PATH

    zh_wav = DEFAULT_SENSEVOICE_MODEL_DIR / "test_wavs" / "zh.wav"
    en_wav = DEFAULT_SENSEVOICE_MODEL_DIR / "test_wavs" / "en.wav"
    if not (
        has_mlx_qwen3_asr()
        and DEFAULT_DIARIZATION_SEG_MODEL_PATH.is_file()
        and DEFAULT_SPEAKER_MODEL_PATH.is_file()
        and zh_wav.is_file()
        and en_wav.is_file()
    ):
        pytest.skip("Local Qwen3-ASR / pyannote / CAM++ models not installed")

    def _read_i16(p: Path) -> np.ndarray:
        with wave.open(str(p), "rb") as w:
            return np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16)

    sil = np.zeros(int(0.6 * 16_000), dtype=np.int16)
    a = _read_i16(zh_wav)
    b = _read_i16(en_wav)
    conv = np.concatenate([a, sil, b, sil, a])
    conv_wav = tmp_path / "raw" / "2026-12-01" / "two_speakers.wav"
    conv_wav.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(conv_wav), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16_000)
        w.writeframes(conv.tobytes())

    backend, mode = default_audio_backend(engine="qwen3", language="zh")
    assert mode == "qwen3"
    assert isinstance(backend, Qwen3ASRBackend)

    vp = VoiceprintStore(tmp_path, similarity_threshold=0.54)
    proc = AudioChunkProcessor(tmp_path, backend=backend, voiceprints=vp, min_enroll_seconds=3.0)
    res = proc.process_chunk(
        conv_wav,
        {"startedAt": "2026-12-01T11:00:00+08:00", "endedAt": "2026-12-01T11:00:30+08:00"},
    )
    assert res["speech_segments"] >= 3

    entries = LogQueryEngine(tmp_path).query(date="2026-12-01", entry_types=["语音"])
    unique_speakers = {e.speaker_id for e in entries}
    assert unique_speakers == {"SPK_001", "SPK_002"}
    # A -> B -> A: first and last speaker must match
    assert entries[0].speaker_id == entries[-1].speaker_id
    assert any("开放时间" in e.body for e in entries)
