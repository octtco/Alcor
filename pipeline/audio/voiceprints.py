"""Passive local voiceprint clustering and auto-enrollment (zero coworker friction).

All voiceprint embeddings stay 100% local in `data/profile/voiceprints/embeddings.json`.
Unknown speakers automatically receive stable anonymous IDs (`SPK_001`, `SPK_002`, ...)
that persist across 5-minute chunks and across days.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
import importlib.util
import json
import math
from pathlib import Path
from typing import Any, Sequence

DEFAULT_SPEAKER_MODEL_PATH = (
    Path.home() / ".cache" / "personal-agent" / "models" / "3dspeaker_speech_eres2netv2_sv_zh-cn_16k-common.onnx"
)
DEFAULT_DIARIZATION_SEG_MODEL_PATH = (
    Path.home() / ".cache" / "personal-agent" / "models" / "sherpa-onnx-pyannote-segmentation-3-0" / "model.onnx"
)
DEFAULT_DENOISER_MODEL_PATH = (
    Path.home() / ".cache" / "personal-agent" / "models" / "dpdfnet4.onnx"
)


def has_sherpa_onnx() -> bool:
    """Return True when `sherpa_onnx` is installed."""
    return importlib.util.find_spec("sherpa_onnx") is not None


@dataclass(frozen=True)
class DiarizedTurn:
    """Single same-speaker turn produced by chunk-level neural diarization."""

    start_sec: float
    end_sec: float
    local_speaker: int


class SherpaSpeakerDiarizer:
    """Chunk-level neural speaker diarization (`pyannote-segmentation-3-0` + CAM++ + FastClustering)."""

    def __init__(
        self,
        segmentation_model: Path | str = DEFAULT_DIARIZATION_SEG_MODEL_PATH,
        embedding_model: Path | str = DEFAULT_SPEAKER_MODEL_PATH,
        *,
        cluster_threshold: float = 0.58,
        min_duration_on: float = 0.3,
        min_duration_off: float = 0.4,
        merge_gap_sec: float = 0.8,
        max_turn_sec: float = 25.0,
        num_threads: int = 2,
    ) -> None:
        self.segmentation_model = Path(segmentation_model).expanduser()
        self.embedding_model = Path(embedding_model).expanduser()
        self.cluster_threshold = cluster_threshold
        self.min_duration_on = min_duration_on
        self.min_duration_off = min_duration_off
        self.merge_gap_sec = merge_gap_sec
        self.max_turn_sec = max_turn_sec
        self.num_threads = num_threads
        self._diarizer: Any = None
        self._extractor = SherpaVoiceprintExtractor(
            self.embedding_model,
            num_threads=num_threads,
            min_duration_sec=1.0,
        )

    @property
    def available(self) -> bool:
        return (
            has_sherpa_onnx()
            and self.segmentation_model.is_file()
            and self.embedding_model.is_file()
        )

    def _ensure_loaded(self) -> Any:
        if self._diarizer is not None:
            return self._diarizer
        if not self.available:
            return None
        import sherpa_onnx  # type: ignore[import-not-found]

        cfg = sherpa_onnx.OfflineSpeakerDiarizationConfig(
            segmentation=sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
                pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(
                    model=str(self.segmentation_model),
                ),
                num_threads=self.num_threads,
            ),
            embedding=sherpa_onnx.SpeakerEmbeddingExtractorConfig(
                model=str(self.embedding_model),
                num_threads=self.num_threads,
            ),
            clustering=sherpa_onnx.FastClusteringConfig(
                num_clusters=-1,
                threshold=self.cluster_threshold,
            ),
            min_duration_on=self.min_duration_on,
            min_duration_off=self.min_duration_off,
        )
        if not cfg.validate():
            return None
        self._diarizer = sherpa_onnx.OfflineSpeakerDiarization(cfg)
        return self._diarizer

    def _merge_and_split_turns(self, raw_turns: list[DiarizedTurn]) -> list[DiarizedTurn]:
        if not raw_turns:
            return []
        merged: list[DiarizedTurn] = [raw_turns[0]]
        for t in raw_turns[1:]:
            prev = merged[-1]
            if (
                t.local_speaker == prev.local_speaker
                and t.start_sec - prev.end_sec <= self.merge_gap_sec
                and (t.end_sec - prev.start_sec) <= self.max_turn_sec
            ):
                merged[-1] = DiarizedTurn(
                    start_sec=prev.start_sec,
                    end_sec=max(prev.end_sec, t.end_sec),
                    local_speaker=prev.local_speaker,
                )
            else:
                merged.append(t)

        final: list[DiarizedTurn] = []
        for t in merged:
            dur = t.end_sec - t.start_sec
            if dur <= self.max_turn_sec:
                final.append(t)
                continue
            cursor = t.start_sec
            while cursor < t.end_sec:
                nxt = min(cursor + self.max_turn_sec, t.end_sec)
                if nxt - cursor >= 0.3:
                    final.append(DiarizedTurn(cursor, nxt, t.local_speaker))
                cursor = nxt
        return final

    @staticmethod
    def _non_overlapping_intervals(
        target_speaker: int,
        all_turns: list[DiarizedTurn],
    ) -> list[tuple[float, float]]:
        """Subtract intervals occupied by other speakers so embeddings stay pure."""
        other_spans = sorted(
            (t.start_sec, t.end_sec) for t in all_turns if t.local_speaker != target_speaker
        )
        clean: list[tuple[float, float]] = []
        for t in all_turns:
            if t.local_speaker != target_speaker:
                continue
            pieces = [(t.start_sec, t.end_sec)]
            for os_, oe_ in other_spans:
                if oe_ <= t.start_sec:
                    continue
                if os_ >= t.end_sec:
                    break
                next_pieces: list[tuple[float, float]] = []
                for ps, pe in pieces:
                    if oe_ <= ps or os_ >= pe:
                        next_pieces.append((ps, pe))
                    else:
                        if ps < os_:
                            next_pieces.append((ps, os_))
                        if oe_ < pe:
                            next_pieces.append((oe_, pe))
                pieces = next_pieces
            for ps, pe in pieces:
                if pe - ps >= 0.35:
                    clean.append((ps, pe))
        return clean

    def diarize(
        self,
        pcm_for_diar: Any,
        raw_pcm: Any | None = None,
        *,
        sample_rate: int = 16_000,
    ) -> tuple[list[DiarizedTurn], dict[int, tuple[tuple[float, ...] | None, float]]]:
        """Run diarization on 16 kHz PCM and return `(turns, speaker_profiles)`.

        `speaker_profiles[local_speaker] = (pooled_unit_embedding_or_None, total_clean_sec)`.
        """
        diarizer = self._ensure_loaded()
        if diarizer is None or pcm_for_diar is None or getattr(pcm_for_diar, "size", 0) < sample_rate // 2:
            return [], {}

        import numpy as np  # type: ignore[import-not-found]

        raw_result = diarizer.process(pcm_for_diar).sort_by_start_time()
        raw_turns = [
            DiarizedTurn(
                start_sec=max(0.0, float(s.start)),
                end_sec=max(float(s.start), float(s.end)),
                local_speaker=int(s.speaker),
            )
            for s in raw_result
            if float(s.end) - float(s.start) >= 0.25
        ]
        if not raw_turns:
            return [], {}

        turns = self._merge_and_split_turns(raw_turns)
        emb_source = pcm_for_diar if raw_pcm is None else pcm_for_diar

        profiles: dict[int, tuple[tuple[float, ...] | None, float]] = {}
        for spk in sorted({t.local_speaker for t in turns}):
            clean_spans = self._non_overlapping_intervals(spk, raw_turns)
            total_clean_sec = sum(e - s for s, e in clean_spans)

            weighted_vecs: list[tuple[float, list[float]]] = []
            short_clips: list[Any] = []
            for s, e in clean_spans:
                i0 = max(0, int(s * sample_rate))
                i1 = min(int(emb_source.size), int(e * sample_rate))
                if i1 <= i0:
                    continue
                seg_pcm = emb_source[i0:i1]
                dur = (i1 - i0) / sample_rate
                if dur >= 1.2:
                    vec = self._extractor.extract(seg_pcm)
                    if vec is not None:
                        weighted_vecs.append((min(dur, 10.0), _l2_normalize(vec)))
                else:
                    short_clips.append(seg_pcm)

            pooled_emb: tuple[float, ...] | None = None
            if weighted_vecs:
                dim = len(weighted_vecs[0][1])
                acc = [0.0] * dim
                for w, v in weighted_vecs:
                    for idx in range(dim):
                        acc[idx] += w * v[idx]
                pooled_emb = tuple(_l2_normalize(acc))
            elif short_clips:
                cat = np.concatenate(short_clips)
                if cat.size >= int(1.0 * sample_rate):
                    vec = self._extractor.extract(cat[: int(20.0 * sample_rate)])
                    if vec is not None:
                        pooled_emb = tuple(_l2_normalize(vec))

            profiles[spk] = (pooled_emb, total_clean_sec)

        return turns, profiles


class SherpaVoiceprintExtractor:
    """Local 3D-Speaker CAM++ voiceprint extractor via `sherpa-onnx` (16 kHz mono float32)."""

    def __init__(
        self,
        model_path: Path | str = DEFAULT_SPEAKER_MODEL_PATH,
        *,
        num_threads: int = 2,
        min_duration_sec: float = 0.8,
        sample_rate: int = 16_000,
    ) -> None:
        self.model_path = Path(model_path).expanduser()
        self.num_threads = num_threads
        self.min_duration_sec = min_duration_sec
        self.sample_rate = sample_rate
        self._extractor: Any = None

    @property
    def available(self) -> bool:
        return has_sherpa_onnx() and self.model_path.is_file()

    def _ensure_loaded(self) -> Any:
        if self._extractor is not None:
            return self._extractor
        if not self.available:
            return None
        import sherpa_onnx  # type: ignore[import-not-found]

        cfg = sherpa_onnx.SpeakerEmbeddingExtractorConfig(
            model=str(self.model_path),
            num_threads=self.num_threads,
        )
        self._extractor = sherpa_onnx.SpeakerEmbeddingExtractor(cfg)
        return self._extractor

    def extract(self, pcm_16k: Any) -> tuple[float, ...] | None:
        """Extract a speaker embedding from 16 kHz float32 PCM, or None if too short/unavailable."""
        if pcm_16k is None:
            return None
        min_samples = int(self.min_duration_sec * self.sample_rate)
        if getattr(pcm_16k, "size", 0) < min_samples:
            return None
        extractor = self._ensure_loaded()
        if extractor is None:
            return None
        stream = extractor.create_stream()
        stream.accept_waveform(self.sample_rate, pcm_16k)
        stream.input_finished()
        if not extractor.is_ready(stream):
            return None
        emb = extractor.compute(stream)
        if not emb:
            return None
        return tuple(float(x) for x in emb)


def cosine_similarity(a: Sequence[float], b: Sequence[float]) -> float:
    if len(a) != len(b) or not a:
        raise ValueError("Embeddings must be non-empty and have identical dimensions")
    dot = sum(x * y for x, y in zip(a, b))
    norm_a = math.sqrt(sum(x * x for x in a))
    norm_b = math.sqrt(sum(y * y for y in b))
    if norm_a == 0.0 or norm_b == 0.0:
        return 0.0
    return dot / (norm_a * norm_b)


def _l2_normalize(vec: Sequence[float]) -> list[float]:
    norm = math.sqrt(sum(x * x for x in vec))
    if norm == 0.0:
        return [0.0 for _ in vec]
    return [x / norm for x in vec]


class VoiceprintStore:
    """Local centroid store for passive speaker clustering & self-voice matching."""

    def __init__(
        self,
        data_dir: Path | str = Path("data"),
        *,
        similarity_threshold: float = 0.75,
    ) -> None:
        self.data_dir = Path(data_dir)
        self.path = self.data_dir / "profile" / "voiceprints" / "embeddings.json"
        self.similarity_threshold = similarity_threshold

    def _load(self) -> dict[str, dict[str, object]]:
        if not self.path.exists():
            return {}
        return json.loads(self.path.read_text(encoding="utf-8"))

    def _save(self, data: dict[str, dict[str, object]]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(
            json.dumps(data, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )

    def enroll_self(self, embedding: Sequence[float]) -> str:
        """Enroll the user's own baseline voiceprint as `我`."""
        data = self._load()
        data["我"] = {
            "centroid": _l2_normalize(embedding),
            "count": 1,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
        self._save(data)
        return "我"

    def _next_anonymous_id(self, data: dict[str, dict[str, object]]) -> str:
        max_num = 0
        for key in data:
            if key.startswith("SPK_"):
                suffix = key[4:]
                if suffix.isdigit():
                    max_num = max(max_num, int(suffix))
        return f"SPK_{max_num + 1:03d}"

    def match_or_enroll(
        self,
        embedding: Sequence[float],
        *,
        allow_enroll: bool = True,
        exclude_ids: set[str] | None = None,
        override_exclude_threshold: float = 0.78,
    ) -> tuple[str, float, bool]:
        """Match embedding against local clusters or passively enroll a new `SPK_xxx` cluster.

        When `allow_enroll` is False (e.g. for very short < 3s fragments), an unmatched
        embedding returns `("未知", best_sim, False)` instead of polluting the store with
        noise singletons. When `exclude_ids` is provided (already-claimed speakers inside
        the same diarized chunk), those IDs are skipped unless cosine similarity exceeds
        `override_exclude_threshold`.

        Returns `(speaker_id, similarity_score, is_new_cluster)`.
        """
        unit_vec = _l2_normalize(embedding)
        data = self._load()
        excluded = exclude_ids or set()

        best_id: str | None = None
        best_sim = -1.0
        for spk_id, entry in data.items():
            centroid = entry.get("centroid")
            if not isinstance(centroid, list) or len(centroid) != len(unit_vec):
                continue
            sim = cosine_similarity(unit_vec, centroid)
            if spk_id in excluded and sim < override_exclude_threshold:
                continue
            if sim > best_sim:
                best_sim = sim
                best_id = spk_id

        now_iso = datetime.now(timezone.utc).isoformat()
        if best_id is not None and best_sim >= self.similarity_threshold:
            entry = data[best_id]
            old_count = int(entry.get("count", 1))
            old_centroid = entry["centroid"]
            assert isinstance(old_centroid, list)
            # Incremental running centroid update (clamped weight so older baseline stays stable)
            weight = min(old_count, 50)
            updated = [
                (old_centroid[i] * weight + unit_vec[i]) / (weight + 1)
                for i in range(len(unit_vec))
            ]
            data[best_id] = {
                "centroid": _l2_normalize(updated),
                "count": old_count + 1,
                "updated_at": now_iso,
            }
            self._consolidate_dict(data, merge_threshold=max(0.64, self.similarity_threshold + 0.14))
            self._save(data)
            return best_id, best_sim, False

        if not allow_enroll:
            return "未知", max(best_sim, 0.0), False

        new_id = self._next_anonymous_id(data)
        data[new_id] = {
            "centroid": unit_vec,
            "count": 1,
            "updated_at": now_iso,
        }
        self._save(data)
        return new_id, 1.0, True

    @staticmethod
    def _consolidate_dict(
        data: dict[str, dict[str, object]],
        *,
        merge_threshold: float = 0.76,
    ) -> dict[str, str]:
        """Merge drifting anonymous `SPK_xxx` clusters whose centroids converge above `merge_threshold`."""
        merged_map: dict[str, str] = {}
        while True:
            keys = sorted(data.keys())
            best_pair: tuple[float, str, str] | None = None
            for i in range(len(keys)):
                k1 = keys[i]
                c1 = data[k1].get("centroid")
                if not isinstance(c1, list):
                    continue
                for j in range(i + 1, len(keys)):
                    k2 = keys[j]
                    # Only merge when at least one side is an anonymous SPK_xxx cluster
                    if not (k1.startswith("SPK_") or k2.startswith("SPK_")):
                        continue
                    c2 = data[k2].get("centroid")
                    if not isinstance(c2, list) or len(c1) != len(c2):
                        continue
                    sim = cosine_similarity(c1, c2)
                    if sim >= merge_threshold and (best_pair is None or sim > best_pair[0]):
                        best_pair = (sim, k1, k2)
            if best_pair is None:
                break
            _, k1, k2 = best_pair
            # Prefer non-anonymous (e.g. "我") as keep target, otherwise higher count
            cnt1 = int(data[k1].get("count", 1))
            cnt2 = int(data[k2].get("count", 1))
            if not k1.startswith("SPK_"):
                keep, drop = k1, k2
            elif not k2.startswith("SPK_"):
                keep, drop = k2, k1
            elif cnt1 >= cnt2:
                keep, drop = k1, k2
            else:
                keep, drop = k2, k1

            keep_c = data[keep]["centroid"]
            drop_c = data[drop]["centroid"]
            assert isinstance(keep_c, list) and isinstance(drop_c, list)
            w_keep = min(int(data[keep].get("count", 1)), 50)
            w_drop = min(int(data[drop].get("count", 1)), 50)
            combined = [
                (keep_c[idx] * w_keep + drop_c[idx] * w_drop) / (w_keep + w_drop)
                for idx in range(len(keep_c))
            ]
            data[keep] = {
                "centroid": _l2_normalize(combined),
                "count": int(data[keep].get("count", 1)) + int(data[drop].get("count", 1)),
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }
            del data[drop]
            merged_map[drop] = keep
        return merged_map

    def consolidate(self, merge_threshold: float = 0.76) -> dict[str, str]:
        """Consolidate duplicate anonymous clusters on disk and return `{dropped: kept}`."""
        data = self._load()
        merged = self._consolidate_dict(data, merge_threshold=merge_threshold)
        if merged:
            self._save(data)
        return merged
