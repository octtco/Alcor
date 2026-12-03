"""Local audio chunk processor: ambient acoustics + Silero VAD + mlx-whisper ASR + passive voiceprints."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta
import importlib.util
import math
from pathlib import Path
import re
import subprocess
from typing import Any, Protocol

from pipeline.align.biometrics import HealthTimeline
from pipeline.audio.voiceprints import (
    DEFAULT_DENOISER_MODEL_PATH,
    DEFAULT_DIARIZATION_SEG_MODEL_PATH,
    DEFAULT_SPEAKER_MODEL_PATH,
    SherpaSpeakerDiarizer,
    SherpaVoiceprintExtractor,
    VoiceprintStore,
    has_sherpa_onnx,
)
from pipeline.store.models import AmbientEntry, SpeechEntry
from pipeline.store.writer import AppendOnlyLogStore

_AFINFO_DURATION_RE = re.compile(r"estimated duration:\s*([0-9.]+)\s*sec")
_AFINFO_BITRATE_RE = re.compile(r"bit rate:\s*([0-9]+)\s*bits per second")

_SAMPLE_RATE = 16_000
_MIN_VALID_AUDIO_BYTES = 2048
_DEFAULT_INITIAL_PROMPT = "以下是普通话和中英文混合的日常对话与口述记录，请使用简体中文标点。"
DEFAULT_QWEN3_ASR_MODEL = "moona3k/mlx-qwen3-asr-1.7b-8bit"
DEFAULT_SENSEVOICE_MODEL_DIR = (
    Path.home()
    / ".cache"
    / "personal-agent"
    / "models"
    / "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17"
)
_SENSEVOICE_SPECIAL_TOKEN_RE = re.compile(r"<\|[^|]+\|>")
_PUNCT_ONLY_RE = re.compile(r"^[\s.,!?;:。，！？；：、…—\-~·'\"“”‘’()（）\[\]【】]+$")
_OPENCC_T2S: Any = None

# Known Whisper silence/subtitle hallucination substrings from YouTube/broadcast training sets.
_HALLUCINATION_SUBSTRINGS: tuple[str, ...] = (
    "请不吝点赞",
    "打赏支持明镜",
    "点点栏目",
    "中文字幕——",
    "中文字幕:",
    "文字幕志愿者",
    "优优独播剧场",
    "用简体中文标点",
    "字幕由",
    "Subtitles by",
    "Amara.org",
)
_HALLUCINATION_EXACT: frozenset[str] = frozenset(
    {
        "thank you.",
        "thank you",
        "thanks for watching.",
        "thanks for watching",
        "感谢观看",
        "谢谢观看",
        "谢谢收看",
        "请订阅",
        "you",
    }
)

_SILERO_MODEL: Any = None
_MODEL_PATH_CACHE: dict[str, str] = {}


def has_mlx_whisper() -> bool:
    """Return True when the optional Apple Silicon `mlx-whisper` extra is installed."""
    return importlib.util.find_spec("mlx_whisper") is not None


def has_mlx_qwen3_asr() -> bool:
    """Return True when the optional Apple Silicon `mlx-qwen3-asr` extra is installed."""
    return importlib.util.find_spec("mlx_qwen3_asr") is not None


def _to_simplified_chinese(text: str) -> str:
    """Normalize occasional Traditional Chinese output to Simplified Chinese when OpenCC is installed."""
    global _OPENCC_T2S
    if not text:
        return text
    if _OPENCC_T2S is None:
        if importlib.util.find_spec("opencc") is None:
            _OPENCC_T2S = False
        else:
            import opencc  # type: ignore[import-not-found]

            _OPENCC_T2S = opencc.OpenCC("t2s")
    if _OPENCC_T2S is False:
        return text
    return str(_OPENCC_T2S.convert(text))


def highpass_filter_pcm(pcm: Any, *, cutoff_hz: float = 80.0, sample_rate: int = _SAMPLE_RATE) -> Any:
    """Zero-phase FFT high-pass filter removing sub-80 Hz wrist thumps, cloth rub, and rumble."""
    import numpy as np  # type: ignore[import-not-found]

    if pcm is None or pcm.size < 64:
        return pcm
    x = pcm.astype(np.float32, copy=True)
    x -= float(np.mean(x))
    spec = np.fft.rfft(x)
    freqs = np.fft.rfftfreq(x.size, d=1.0 / sample_rate)
    # Smooth cosine roll-off between cutoff_hz*0.5 and cutoff_hz to avoid ringing
    low = cutoff_hz * 0.5
    mask = np.ones_like(freqs, dtype=np.float32)
    mask[freqs <= low] = 0.0
    trans = (freqs > low) & (freqs < cutoff_hz)
    mask[trans] = 0.5 * (1.0 - np.cos(np.pi * (freqs[trans] - low) / (cutoff_hz - low)))
    filtered = np.fft.irfft(spec * mask, n=x.size)
    return filtered.astype(np.float32)


class SherpaSpeechDenoiser:
    """Local 16 kHz neural speech denoiser (`DPDFNet4`) via `sherpa-onnx`.

    Strips room/AC noise and light reverberation BEFORE dynamic range boosting so quiet
    far-field / torso-shadowed speakers can be amplified cleanly without blowing up hiss.
    """

    def __init__(
        self,
        model_path: Path | str = DEFAULT_DENOISER_MODEL_PATH,
        *,
        num_threads: int = 4,
    ) -> None:
        self.model_path = Path(model_path).expanduser()
        self.num_threads = num_threads
        self._denoiser: Any = None

    @property
    def available(self) -> bool:
        return has_sherpa_onnx() and self.model_path.is_file()

    def _ensure_loaded(self) -> Any:
        if self._denoiser is not None:
            return self._denoiser
        if not self.available:
            return None
        import sherpa_onnx  # type: ignore[import-not-found]

        name = self.model_path.name.lower()
        if "gtcrn" in name:
            model_cfg = sherpa_onnx.OfflineSpeechDenoiserModelConfig(
                gtcrn=sherpa_onnx.OfflineSpeechDenoiserGtcrnModelConfig(model=str(self.model_path)),
                num_threads=self.num_threads,
            )
        else:
            model_cfg = sherpa_onnx.OfflineSpeechDenoiserModelConfig(
                dpdfnet=sherpa_onnx.OfflineSpeechDenoiserDpdfNetModelConfig(model=str(self.model_path)),
                num_threads=self.num_threads,
            )
        cfg = sherpa_onnx.OfflineSpeechDenoiserConfig(model=model_cfg)
        if not cfg.validate():
            return None
        self._denoiser = sherpa_onnx.OfflineSpeechDenoiser(cfg)
        return self._denoiser

    def denoise(self, pcm_16k: Any, *, sample_rate: int = _SAMPLE_RATE) -> Any:
        if pcm_16k is None or getattr(pcm_16k, "size", 0) < 64:
            return pcm_16k
        denoiser = self._ensure_loaded()
        if denoiser is None:
            return pcm_16k
        import numpy as np  # type: ignore[import-not-found]

        out = denoiser(pcm_16k.astype(np.float32, copy=False), sample_rate)
        enhanced = np.asarray(out.samples, dtype=np.float32)
        if enhanced.size == 0:
            return pcm_16k
        return enhanced


def presence_boost_pcm(
    pcm: Any,
    *,
    shelf_hz: float = 1800.0,
    boost_db: float = 3.5,
    sample_rate: int = _SAMPLE_RATE,
) -> Any:
    """Gentle high-shelf boost (1.8–6 kHz) restoring consonants attenuated by body/sleeve shadow."""
    import numpy as np  # type: ignore[import-not-found]

    if pcm is None or pcm.size < 128 or boost_db <= 0.0:
        return pcm
    x = pcm.astype(np.float32, copy=False)
    spec = np.fft.rfft(x)
    freqs = np.fft.rfftfreq(x.size, d=1.0 / sample_rate)
    gain_lin = 10.0 ** (boost_db / 20.0)
    mask = np.ones_like(freqs, dtype=np.float32)
    hi = min(6200.0, sample_rate * 0.45)
    lo = shelf_hz
    mid = (freqs >= lo) & (freqs <= hi)
    # Smooth cosine ramp up from lo to lo+1200 Hz, flat through 6.2 kHz
    ramp_end = min(hi, lo + 1200.0)
    ramp = (freqs >= lo) & (freqs < ramp_end)
    mask[ramp] = 1.0 + (gain_lin - 1.0) * 0.5 * (1.0 - np.cos(np.pi * (freqs[ramp] - lo) / (ramp_end - lo)))
    mask[(freqs >= ramp_end) & (freqs <= hi)] = gain_lin
    return np.fft.irfft(spec * mask, n=x.size).astype(np.float32)


def prepare_pcm_for_diarization(
    pcm: Any,
    *,
    target_rms: float = 0.14,
    noise_floor_rms: float = 0.0035,  # ~ -49 dBFS: do not amplify dead silence
    max_gain: float = 24.0,
    denoiser: SherpaSpeechDenoiser | None = None,
) -> Any:
    """High-pass + frame-level sliding-window AGC so quiet far-field (right-side) speakers
    are lifted to the same level as the wearer's near-field wrist voice without boosting silence.
    """
    import numpy as np  # type: ignore[import-not-found]

    hp = highpass_filter_pcm(pcm, cutoff_hz=80.0)
    if hp.size == 0:
        return hp
    if denoiser is not None and denoiser.available:
        hp = denoiser.denoise(hp, sample_rate=_SAMPLE_RATE)

    hop = _SAMPLE_RATE // 4  # 250 ms frames
    n_frames = max(1, int(math.ceil(hp.size / hop)))
    frame_gains = np.ones(n_frames, dtype=np.float32)
    for idx in range(n_frames):
        seg = hp[idx * hop : (idx + 1) * hop]
        if seg.size == 0:
            continue
        rms = float(np.sqrt(np.mean(np.square(seg, dtype=np.float64))))
        if rms >= noise_floor_rms:
            frame_gains[idx] = min(target_rms / rms, max_gain)
        else:
            frame_gains[idx] = 1.0

    # Smooth gain envelope across neighboring frames (3-frame kernel) to prevent abrupt steps
    if n_frames >= 3:
        kernel = np.array([0.25, 0.5, 0.25], dtype=np.float32)
        frame_gains = np.convolve(np.pad(frame_gains, (1, 1), mode="edge"), kernel, mode="valid")

    sample_gains = np.repeat(frame_gains, hop)[: hp.size]
    return np.tanh(hp * sample_gains).astype(np.float32)


def has_silero_vad() -> bool:
    """Return True when `silero_vad` and `torch` are installed."""
    return (
        importlib.util.find_spec("silero_vad") is not None
        and importlib.util.find_spec("torch") is not None
    )


def resolve_local_model_path(model_repo: str) -> str:
    """Resolve HF repo ID to local snapshot directory once to avoid per-call network checks."""
    if model_repo in _MODEL_PATH_CACHE:
        return _MODEL_PATH_CACHE[model_repo]
    if Path(model_repo).exists():
        _MODEL_PATH_CACHE[model_repo] = model_repo
        return model_repo
    try:
        from huggingface_hub import snapshot_download  # type: ignore[import-not-found]

        try:
            local_path = snapshot_download(model_repo, local_files_only=True)
        except Exception:
            local_path = snapshot_download(model_repo)
        _MODEL_PATH_CACHE[model_repo] = local_path
        return local_path
    except Exception:
        return model_repo


def decode_pcm_16k(audio_path: Path) -> Any:
    """Decode any audio container to 16 kHz mono float32 numpy array via `ffmpeg`, or None."""
    if not audio_path.exists() or audio_path.stat().st_size < _MIN_VALID_AUDIO_BYTES:
        return None
    if importlib.util.find_spec("numpy") is None:
        return None
    import numpy as np  # type: ignore[import-not-found]

    try:
        proc = subprocess.run(
            [
                "ffmpeg",
                "-nostdin",
                "-v",
                "error",
                "-i",
                str(audio_path),
                "-f",
                "f32le",
                "-acodec",
                "pcm_f32le",
                "-ac",
                "1",
                "-ar",
                str(_SAMPLE_RATE),
                "-",
            ],
            capture_output=True,
            timeout=30,
            check=False,
        )
    except (FileNotFoundError, subprocess.SubprocessError):
        return None

    if proc.returncode != 0 or not proc.stdout:
        return None
    pcm = np.frombuffer(proc.stdout, dtype=np.float32)
    if pcm.size < _SAMPLE_RATE // 2:  # < 0.5s
        return None
    return pcm


def compute_dbfs_stats(pcm: Any) -> tuple[float, float, float]:
    """Return `(duration_sec, mean_dbfs, peak_dbfs)` from float32 PCM samples in [-1, 1]."""
    import numpy as np  # type: ignore[import-not-found]

    duration = float(pcm.size) / _SAMPLE_RATE
    rms = float(np.sqrt(np.mean(np.square(pcm, dtype=np.float64))))
    peak = float(np.max(np.abs(pcm)))
    mean_db = 20.0 * math.log10(max(rms, 1e-6))
    peak_db = 20.0 * math.log10(max(peak, 1e-6))
    return duration, mean_db, peak_db


def normalize_speech_clip(
    pcm: Any,
    *,
    target_peak: float = 0.707,
    target_rms: float = 0.16,
    max_gain: float = 16.0,
    soft_drc: bool = False,
) -> Any:
    """Remove DC offset and normalize wrist-captured speech.

    When `soft_drc=True` (used after neural denoising for far-field ASR), normalizes by
    active-speech RMS with soft-knee `tanh` limiting so a single loud tap/syllable never
    suppresses a quieter speaker sitting on the opposite side of the body.
    """
    import numpy as np  # type: ignore[import-not-found]

    clip = pcm.astype(np.float32, copy=True)
    if clip.size == 0:
        return clip
    clip -= float(np.mean(clip))
    peak = float(np.max(np.abs(clip)))
    if peak <= 1e-5:
        return clip

    if soft_drc:
        # Compute trimmed active RMS in [p55, p97] so both pauses and loud wrist-knock spikes
        # are excluded from the loudness estimate.
        abs_c = np.abs(clip)
        p55 = float(np.percentile(abs_c, 55.0))
        p97 = float(np.percentile(abs_c, 97.0))
        band = clip[(abs_c >= max(p55, 1e-5)) & (abs_c <= max(p97, p55 + 1e-5))]
        rms = float(np.sqrt(np.mean(np.square(band, dtype=np.float64)))) if band.size else 0.0
        if rms > 1e-5:
            gain = min(target_rms / rms, max_gain)
            # Soft-knee limiter keeps loud transients natural while lifting quiet consonants
            return np.tanh(clip * gain).astype(np.float32)

    gain = min(target_peak / peak, max_gain)
    return np.clip(clip * gain, -1.0, 1.0)


def detect_speech_windows(
    pcm: Any,
    *,
    threshold: float = 0.5,
    merge_gap_sec: float = 0.35,
    min_window_peak_dbfs: float = -38.0,
    max_speech_duration_s: float = 12.0,
) -> list[tuple[float, float]]:
    """Run local Silero VAD + peak loudness floor to isolate real wrist-captured speech."""
    global _SILERO_MODEL
    if not has_silero_vad():
        return [(0.0, float(pcm.size) / _SAMPLE_RATE)]

    import numpy as np  # type: ignore[import-not-found]
    import torch  # type: ignore[import-not-found]
    from silero_vad import get_speech_timestamps, load_silero_vad  # type: ignore[import-not-found]

    if _SILERO_MODEL is None:
        _SILERO_MODEL = load_silero_vad()

    wav_tensor = torch.from_numpy(pcm.copy())
    raw_spans = get_speech_timestamps(
        wav_tensor,
        _SILERO_MODEL,
        sampling_rate=_SAMPLE_RATE,
        threshold=threshold,
        min_speech_duration_ms=300,
        min_silence_duration_ms=350,
        speech_pad_ms=150,
        max_speech_duration_s=max_speech_duration_s,
        return_seconds=True,
    )
    if not raw_spans:
        return []

    filtered: list[tuple[float, float]] = []
    for span in raw_spans:
        s = float(span["start"])
        e = float(span["end"])
        i0 = max(0, int(s * _SAMPLE_RATE))
        i1 = min(int(pcm.size), int(e * _SAMPLE_RATE))
        if i1 <= i0:
            continue
        peak = float(np.max(np.abs(pcm[i0:i1])))
        peak_db = 20.0 * math.log10(max(peak, 1e-6))
        if peak_db >= min_window_peak_dbfs:
            filtered.append((s, e))

    if not filtered:
        return []

    merged: list[tuple[float, float]] = []
    cur_start, cur_end = filtered[0]
    for s, e in filtered[1:]:
        if s - cur_end <= merge_gap_sec:
            cur_end = max(cur_end, e)
        else:
            merged.append((cur_start, cur_end))
            cur_start, cur_end = s, e
    merged.append((cur_start, cur_end))
    return merged


def _pack_vad_windows(
    pcm: Any,
    windows: list[tuple[float, float]],
    gap_sec: float = 0.5,
) -> tuple[Any, list[tuple[float, float, float]]]:
    """Concatenate VAD speech slices into one compact PCM buffer for a single Whisper pass.

    Returns `(packed_pcm, offset_map)` where each entry in `offset_map` is
    `(packed_start_sec, packed_end_sec, orig_start_sec)`.
    """
    import numpy as np  # type: ignore[import-not-found]

    pieces: list[Any] = []
    offset_map: list[tuple[float, float, float]] = []
    gap_samples = int(gap_sec * _SAMPLE_RATE)
    silence = np.zeros(gap_samples, dtype=np.float32)

    cursor_samples = 0
    for idx, (win_start, win_end) in enumerate(windows):
        i0 = max(0, int(win_start * _SAMPLE_RATE))
        i1 = min(int(pcm.size), int(win_end * _SAMPLE_RATE))
        if i1 - i0 < _SAMPLE_RATE // 4:
            continue
        if pieces:
            pieces.append(silence)
            cursor_samples += gap_samples
        slice_pcm = pcm[i0:i1].astype(np.float32, copy=True)
        # Independently normalize each speech window (capped at +24 dB gain) so a loud
        # nearby cough/tap doesn't drown out quieter wrist-distance speech in the same pass.
        win_peak = float(np.max(np.abs(slice_pcm)))
        if win_peak > 1e-5:
            target_peak = 0.707  # -3 dBFS
            gain = min(target_peak / win_peak, 16.0)
            slice_pcm = np.clip(slice_pcm * gain, -1.0, 1.0)
        packed_start = cursor_samples / _SAMPLE_RATE
        cursor_samples += int(slice_pcm.size)
        packed_end = cursor_samples / _SAMPLE_RATE
        pieces.append(slice_pcm)
        offset_map.append((packed_start, packed_end, i0 / _SAMPLE_RATE))

    if not pieces:
        return np.zeros(0, dtype=np.float32), []
    return np.concatenate(pieces), offset_map


def _remap_packed_time(packed_t: float, offset_map: list[tuple[float, float, float]]) -> float:
    """Map a timestamp in packed VAD audio back to its exact second in the original audio."""
    for p_start, p_end, orig_start in offset_map:
        if p_start <= packed_t <= p_end:
            return orig_start + (packed_t - p_start)
        if packed_t < p_start:
            return orig_start
    last_start, last_end, last_orig = offset_map[-1]
    return last_orig + (last_end - last_start)


def is_hallucinated_segment(seg: dict[str, Any]) -> bool:
    """Filter classic Whisper silence/subtitle hallucinations while preserving real speech."""
    text = str(seg.get("text") or "").strip()
    if not text:
        return True

    no_speech = float(seg.get("no_speech_prob") or 0.0)
    avg_logprob = float(seg.get("avg_logprob") or 0.0)
    compression = float(seg.get("compression_ratio") or 1.0)

    if no_speech > 0.6:
        return True
    if avg_logprob < -0.85:
        return True
    if compression > 2.2:
        return True

    for phrase in _HALLUCINATION_SUBSTRINGS:
        if phrase in text:
            return True

    if text.lower().strip(" .,!。，！") in _HALLUCINATION_EXACT and (no_speech > 0.25 or avg_logprob < -0.6):
        return True

    return False


def probe_audio_description(audio_path: Path, *, speech_ratio: float | None = None) -> str:
    """Inspect objective file/acoustic properties locally."""
    size_kb = max(1, (audio_path.stat().st_size + 1023) // 1024)
    pcm = decode_pcm_16k(audio_path)
    if pcm is not None:
        duration, mean_db, peak_db = compute_dbfs_stats(pcm)
        details = [
            f"时长 {duration:.1f}s",
            f"平均 {mean_db:.0f} dBFS",
            f"峰值 {peak_db:.0f} dBFS",
        ]
        if speech_ratio is not None:
            details.append(f"人声占比 {round(speech_ratio * 100)}%")
        details.append(f"{size_kb} KB")
        return f"原始环境音频已归档（{'，'.join(details)}）"

    try:
        proc = subprocess.run(
            ["afinfo", str(audio_path)],
            capture_output=True,
            text=True,
            timeout=3,
            check=False,
        )
        if proc.returncode == 0:
            dur_match = _AFINFO_DURATION_RE.search(proc.stdout)
            br_match = _AFINFO_BITRATE_RE.search(proc.stdout)
            details = []
            if dur_match:
                details.append(f"时长 {float(dur_match.group(1)):.1f}s")
            if br_match:
                details.append(f"{round(int(br_match.group(1)) / 1000)} kbps")
            details.append(f"{size_kb} KB")
            return f"原始环境音频已归档（{'，'.join(details)}）"
    except (FileNotFoundError, subprocess.SubprocessError):
        pass
    return f"原始环境音频已归档（{size_kb} KB）"


@dataclass(frozen=True)
class TranscriptSegment:
    """Single timestamped speech segment extracted from an audio chunk."""

    start_sec: float
    end_sec: float
    text: str
    speaker_id: str | None = None
    embedding: tuple[float, ...] | None = None
    local_speaker: int | None = None
    speaker_total_sec: float | None = None


@dataclass(frozen=True)
class AmbientSummary:
    """Objective acoustic summary preserving non-speech ambient context."""

    description: str
    mean_dbfs: float | None = None
    events: tuple[str, ...] = field(default_factory=tuple)


class AudioBackend(Protocol):
    """Pluggable local audio analysis + transcription backend."""

    def analyze_ambient(self, audio_path: Path) -> AmbientSummary: ...
    def transcribe(self, audio_path: Path) -> list[TranscriptSegment]: ...


class AcousticOnlyBackend:
    """Lightweight built-in backend used when `mlx-whisper` is not installed yet."""

    def analyze_ambient(self, audio_path: Path) -> AmbientSummary:
        return AmbientSummary(description=probe_audio_description(audio_path))

    def transcribe(self, audio_path: Path) -> list[TranscriptSegment]:
        return []


def _resolve_sensevoice_files(model_dir: Path | str) -> tuple[Path, Path] | None:
    """Locate SenseVoice ONNX model (`model.onnx` preferred over `model.int8.onnx`) and `tokens.txt`."""
    root = Path(model_dir).expanduser()
    if not root.is_dir():
        return None
    tokens = root / "tokens.txt"
    if not tokens.is_file():
        return None
    for candidate in ("model.onnx", "model.int8.onnx"):
        model_file = root / candidate
        if model_file.is_file():
            return model_file, tokens
    return None


def has_sensevoice_model(model_dir: Path | str = DEFAULT_SENSEVOICE_MODEL_DIR) -> bool:
    """Return True when `sherpa-onnx` and local SenseVoice model files are available."""
    return has_sherpa_onnx() and _resolve_sensevoice_files(model_dir) is not None


class SherpaSenseVoiceBackend:
    """Local Chinese/multilingual ASR using Silero VAD + SenseVoice-Small + CAM++ speaker embeddings."""

    def __init__(
        self,
        model_dir: Path | str = DEFAULT_SENSEVOICE_MODEL_DIR,
        *,
        language: str | None = "zh",
        vad_enabled: bool = True,
        num_threads: int = 4,
        speaker_model: Path | str | None = DEFAULT_SPEAKER_MODEL_PATH,
        speaker_extractor: SherpaVoiceprintExtractor | None = None,
    ) -> None:
        self.model_dir = Path(model_dir).expanduser()
        self.language = (language or "auto").strip() or "auto"
        self.vad_enabled = vad_enabled
        self.num_threads = num_threads
        self._recognizer: Any = None
        if speaker_extractor is not None:
            self.speaker_extractor: SherpaVoiceprintExtractor | None = speaker_extractor
        elif speaker_model:
            self.speaker_extractor = SherpaVoiceprintExtractor(speaker_model)
        else:
            self.speaker_extractor = None
        self._last_speech_ratio: dict[Path, float] = {}

    def _ensure_recognizer(self) -> Any:
        if self._recognizer is not None:
            return self._recognizer
        resolved = _resolve_sensevoice_files(self.model_dir)
        if resolved is None:
            raise RuntimeError(
                f"SenseVoice 模型未找到: {self.model_dir}。请先下载 sherpa-onnx SenseVoice 模型。"
            )
        model_file, tokens_file = resolved
        import sherpa_onnx  # type: ignore[import-not-found]

        self._recognizer = sherpa_onnx.OfflineRecognizer.from_sense_voice(
            model=str(model_file),
            tokens=str(tokens_file),
            num_threads=self.num_threads,
            use_itn=True,
            language=self.language,
        )
        return self._recognizer

    def analyze_ambient(self, audio_path: Path) -> AmbientSummary:
        speech_ratio = self._last_speech_ratio.pop(audio_path, None)
        return AmbientSummary(
            description=probe_audio_description(audio_path, speech_ratio=speech_ratio)
        )

    def transcribe(self, audio_path: Path) -> list[TranscriptSegment]:
        pcm = decode_pcm_16k(audio_path)
        if pcm is None:
            self._last_speech_ratio[audio_path] = 0.0
            return []

        total_dur = max(float(pcm.size) / _SAMPLE_RATE, 0.001)
        if self.vad_enabled and has_silero_vad():
            windows = detect_speech_windows(pcm)
        else:
            # Slice into <=12s chunks if VAD is disabled so SenseVoice stays accurate.
            step = 12.0
            windows = [
                (t, min(t + step, total_dur))
                for t in [i * step for i in range(int(math.ceil(total_dur / step)))]
            ]

        speech_sec = sum(max(0.0, e - s) for s, e in windows)
        self._last_speech_ratio[audio_path] = min(1.0, speech_sec / total_dur)

        if not windows:
            return []

        recognizer = self._ensure_recognizer()
        segments: list[TranscriptSegment] = []
        for win_start, win_end in windows:
            i0 = max(0, int(win_start * _SAMPLE_RATE))
            i1 = min(int(pcm.size), int(win_end * _SAMPLE_RATE))
            if i1 - i0 < _SAMPLE_RATE // 4:
                continue

            clip = normalize_speech_clip(pcm[i0:i1])
            stream = recognizer.create_stream()
            stream.accept_waveform(_SAMPLE_RATE, clip)
            recognizer.decode_stream(stream)

            raw_text = str(getattr(stream.result, "text", "") or "")
            text = _SENSEVOICE_SPECIAL_TOKEN_RE.sub("", raw_text).strip()
            if not text or _PUNCT_ONLY_RE.match(text):
                continue

            embedding: tuple[float, ...] | None = None
            if self.speaker_extractor is not None:
                embedding = self.speaker_extractor.extract(clip)

            segments.append(
                TranscriptSegment(
                    start_sec=win_start,
                    end_sec=max(win_end, win_start),
                    text=text,
                    embedding=embedding,
                )
            )

        return segments


class MlxWhisperBackend:
    """Apple Silicon GPU local transcription using Silero VAD + `mlx-whisper` + optional CAM++ voiceprints."""

    def __init__(
        self,
        model: str = "mlx-community/whisper-large-v3-turbo",
        *,
        language: str | None = None,
        vad_enabled: bool = True,
        initial_prompt: str = _DEFAULT_INITIAL_PROMPT,
        speaker_model: Path | str | None = DEFAULT_SPEAKER_MODEL_PATH,
        speaker_extractor: SherpaVoiceprintExtractor | None = None,
    ) -> None:
        self.model = model
        self.language = language
        self.vad_enabled = vad_enabled
        self.initial_prompt = initial_prompt
        if speaker_extractor is not None:
            self.speaker_extractor: SherpaVoiceprintExtractor | None = speaker_extractor
        elif speaker_model:
            self.speaker_extractor = SherpaVoiceprintExtractor(speaker_model)
        else:
            self.speaker_extractor = None
        self._last_speech_ratio: dict[Path, float] = {}

    def analyze_ambient(self, audio_path: Path) -> AmbientSummary:
        speech_ratio = self._last_speech_ratio.pop(audio_path, None)
        return AmbientSummary(
            description=probe_audio_description(audio_path, speech_ratio=speech_ratio)
        )

    def transcribe(self, audio_path: Path) -> list[TranscriptSegment]:
        try:
            import mlx_whisper  # type: ignore[import-not-found]
        except ImportError as exc:
            raise RuntimeError(
                "mlx-whisper 未安装。请运行 `uv pip install -e '.[audio]'` 安装 Apple Silicon 本地转写依赖。"
            ) from exc

        pcm = decode_pcm_16k(audio_path)
        if pcm is None:
            self._last_speech_ratio[audio_path] = 0.0
            return []

        total_dur = max(float(pcm.size) / _SAMPLE_RATE, 0.001)
        if self.vad_enabled and has_silero_vad():
            windows = detect_speech_windows(pcm)
        else:
            windows = [(0.0, total_dur)]

        speech_sec = sum(max(0.0, e - s) for s, e in windows)
        self._last_speech_ratio[audio_path] = min(1.0, speech_sec / total_dur)

        if not windows:
            return []

        local_model = resolve_local_model_path(self.model)
        segments: list[TranscriptSegment] = []
        for win_start, win_end in windows:
            i0 = max(0, int(win_start * _SAMPLE_RATE))
            i1 = min(int(pcm.size), int(win_end * _SAMPLE_RATE))
            if i1 - i0 < _SAMPLE_RATE // 4:
                continue
            clip = normalize_speech_clip(pcm[i0:i1])
            transcribe_kwargs: dict[str, Any] = {
                "path_or_hf_repo": local_model,
                "initial_prompt": self.initial_prompt,
                "condition_on_previous_text": False,
                "no_speech_threshold": 0.6,
                "logprob_threshold": -1.0,
                "compression_ratio_threshold": 2.2,
            }
            if self.language:
                transcribe_kwargs["language"] = self.language
            result = mlx_whisper.transcribe(clip, **transcribe_kwargs)
            for seg in result.get("segments") or []:
                if is_hallucinated_segment(seg):
                    continue
                text = str(seg.get("text") or "").strip()
                seg_rel_start = max(0.0, float(seg.get("start", 0.0)))
                seg_rel_end = max(seg_rel_start, float(seg.get("end", seg_rel_start)))
                orig_start = win_start + seg_rel_start
                orig_end = win_start + seg_rel_end

                embedding: tuple[float, ...] | None = None
                if self.speaker_extractor is not None:
                    s0 = max(0, int(seg_rel_start * _SAMPLE_RATE))
                    s1 = min(int(clip.size), int(seg_rel_end * _SAMPLE_RATE))
                    sub_clip = clip[s0:s1] if s1 > s0 else clip
                    embedding = self.speaker_extractor.extract(sub_clip)

                segments.append(
                    TranscriptSegment(
                        start_sec=orig_start,
                        end_sec=max(orig_end, orig_start),
                        text=text,
                        embedding=embedding,
                    )
                )

        return segments


def _qwen3_language_name(language: str | None) -> str | None:
    if not language:
        return None
    low = language.strip().lower()
    if low in {"auto", ""}:
        return None
    mapping = {
        "zh": "Chinese",
        "zh-cn": "Chinese",
        "chinese": "Chinese",
        "en": "English",
        "english": "English",
        "ja": "Japanese",
        "japanese": "Japanese",
        "ko": "Korean",
        "korean": "Korean",
        "yue": "Cantonese",
        "cantonese": "Cantonese",
    }
    return mapping.get(low, language.strip())


class Qwen3ASRBackend:
    """Apple Silicon MLX local ASR (`Qwen3-ASR-1.7B`) + DPDFNet4 enhancement + pyannote + ERes2NetV2."""

    def __init__(
        self,
        model: str = DEFAULT_QWEN3_ASR_MODEL,
        *,
        language: str | None = "zh",
        context: str = "",
        vad_enabled: bool = True,
        speaker_model: Path | str | None = DEFAULT_SPEAKER_MODEL_PATH,
        diarization_model: Path | str | None = DEFAULT_DIARIZATION_SEG_MODEL_PATH,
        denoiser_model: Path | str | None = None,
        diarization_cluster_threshold: float = 0.62,
        min_turn_peak_dbfs: float = -46.0,
        diarizer: SherpaSpeakerDiarizer | None = None,
        speaker_extractor: SherpaVoiceprintExtractor | None = None,
        denoiser: SherpaSpeechDenoiser | None = None,
    ) -> None:
        self.model = model
        self.language = language
        self.context = context
        self.vad_enabled = vad_enabled
        self.min_turn_peak_dbfs = min_turn_peak_dbfs
        self._session: Any = None
        if denoiser is not None:
            self.denoiser: SherpaSpeechDenoiser | None = denoiser
        elif denoiser_model:
            self.denoiser = SherpaSpeechDenoiser(denoiser_model)
        else:
            self.denoiser = None

        if diarizer is not None:
            self.diarizer: SherpaSpeakerDiarizer | None = diarizer
        elif diarization_model and speaker_model:
            self.diarizer = SherpaSpeakerDiarizer(
                segmentation_model=diarization_model,
                embedding_model=speaker_model,
                cluster_threshold=diarization_cluster_threshold,
            )
        else:
            self.diarizer = None

        if speaker_extractor is not None:
            self.speaker_extractor: SherpaVoiceprintExtractor | None = speaker_extractor
        elif speaker_model:
            self.speaker_extractor = SherpaVoiceprintExtractor(speaker_model)
        else:
            self.speaker_extractor = None

        self._last_speech_ratio: dict[Path, float] = {}

    def _ensure_session(self) -> Any:
        if self._session is not None:
            return self._session
        try:
            import mlx_qwen3_asr  # type: ignore[import-not-found]
        except ImportError as exc:
            raise RuntimeError(
                "mlx-qwen3-asr 未安装。请运行 `uv pip install mlx-qwen3-asr` 安装 Apple Silicon 本地 Qwen3-ASR。"
            ) from exc

        local_model = resolve_local_model_path(self.model)
        self._session = mlx_qwen3_asr.Session(model=local_model)
        return self._session

    def analyze_ambient(self, audio_path: Path) -> AmbientSummary:
        speech_ratio = self._last_speech_ratio.pop(audio_path, None)
        return AmbientSummary(
            description=probe_audio_description(audio_path, speech_ratio=speech_ratio)
        )

    def _clean_text(self, raw_text: str) -> str:
        text = raw_text.strip()
        if not text:
            return ""
        qwen_lang = _qwen3_language_name(self.language)
        if qwen_lang in (None, "Chinese"):
            text = _to_simplified_chinese(text)
        text = text.strip()
        if not text or _PUNCT_ONLY_RE.match(text):
            return ""
        return text

    def transcribe(self, audio_path: Path) -> list[TranscriptSegment]:
        import numpy as np  # type: ignore[import-not-found]

        pcm = decode_pcm_16k(audio_path)
        if pcm is None:
            self._last_speech_ratio[audio_path] = 0.0
            return []

        total_dur = max(float(pcm.size) / _SAMPLE_RATE, 0.001)
        _, _, chunk_peak_db = compute_dbfs_stats(pcm)
        if chunk_peak_db < self.min_turn_peak_dbfs:
            self._last_speech_ratio[audio_path] = 0.0
            return []

        # Run 80 Hz high-pass (+ optional denoiser if explicitly configured).
        # Empirical ablation shows Qwen3-ASR-1.7B achieves highest Chinese accuracy on clean
        # high-passed + adaptive-AGC audio without external single-channel denoisers altering plosives.
        hp_pcm = highpass_filter_pcm(pcm, cutoff_hz=80.0)
        if self.denoiser is not None and self.denoiser.available:
            clean_pcm = self.denoiser.denoise(hp_pcm, sample_rate=_SAMPLE_RATE)
        else:
            clean_pcm = hp_pcm

        # Path 1 (preferred): Chunk-level neural diarization (pyannote-3.0 + ERes2NetV2 FastClustering).
        use_diar = self.diarizer is not None and self.diarizer.available
        segments: list[TranscriptSegment] = []
        qwen_lang = _qwen3_language_name(self.language)

        if use_diar:
            assert self.diarizer is not None
            diar_pcm = prepare_pcm_for_diarization(pcm, denoiser=self.denoiser)

            turns, spk_profiles = self.diarizer.diarize(diar_pcm, raw_pcm=clean_pcm, sample_rate=_SAMPLE_RATE)
            speech_sec = sum(max(0.0, t.end_sec - t.start_sec) for t in turns)
            self._last_speech_ratio[audio_path] = min(1.0, speech_sec / total_dur)
            if not turns:
                return []

            session = self._ensure_session()
            for turn in turns:
                i0 = max(0, int(turn.start_sec * _SAMPLE_RATE))
                i1 = min(int(clean_pcm.size), int(turn.end_sec * _SAMPLE_RATE))
                if i1 - i0 < _SAMPLE_RATE // 4:
                    continue
                raw_slice = pcm[i0 : min(i1, int(pcm.size))]
                turn_peak = float(np.max(np.abs(raw_slice))) if raw_slice.size else 0.0
                turn_peak_db = 20.0 * math.log10(max(turn_peak, 1e-6))
                if turn_peak_db < self.min_turn_peak_dbfs:
                    continue

                # Restore torso-attenuated consonants + trimmed-RMS soft-DRC for quiet right-side speakers.
                turn_clean = clean_pcm[i0:i1]
                clip = normalize_speech_clip(
                    presence_boost_pcm(turn_clean, shelf_hz=1800.0, boost_db=2.5),
                    target_rms=0.14,
                    max_gain=32.0,
                    soft_drc=True,
                )
                res = session.transcribe(
                    clip,
                    language=qwen_lang,
                    context=self.context,
                )
                text = self._clean_text(str(getattr(res, "text", "") or ""))
                if not text:
                    continue

                pooled_emb, total_clean_sec = spk_profiles.get(turn.local_speaker, (None, 0.0))
                segments.append(
                    TranscriptSegment(
                        start_sec=turn.start_sec,
                        end_sec=max(turn.end_sec, turn.start_sec),
                        text=text,
                        embedding=pooled_emb,
                        local_speaker=turn.local_speaker,
                        speaker_total_sec=total_clean_sec,
                    )
                )
            return segments

        # Path 2 (fallback when pyannote segmentation model is absent): Silero VAD + speaker extractor.
        if self.vad_enabled and has_silero_vad():
            windows = detect_speech_windows(clean_pcm, max_speech_duration_s=20.0, min_window_peak_dbfs=self.min_turn_peak_dbfs)
        else:
            step = 20.0
            windows = [
                (t, min(t + step, total_dur))
                for t in [i * step for i in range(int(math.ceil(total_dur / step)))]
            ]

        speech_sec = sum(max(0.0, e - s) for s, e in windows)
        self._last_speech_ratio[audio_path] = min(1.0, speech_sec / total_dur)
        if not windows:
            return []

        session = self._ensure_session()
        for win_start, win_end in windows:
            i0 = max(0, int(win_start * _SAMPLE_RATE))
            i1 = min(int(clean_pcm.size), int(win_end * _SAMPLE_RATE))
            if i1 - i0 < _SAMPLE_RATE // 4:
                continue
            turn_clean = clean_pcm[i0:i1]
            clip = normalize_speech_clip(
                presence_boost_pcm(turn_clean, shelf_hz=1800.0, boost_db=3.5),
                target_rms=0.16,
                max_gain=32.0,
                soft_drc=True,
            )
            res = session.transcribe(clip, language=qwen_lang, context=self.context)
            text = self._clean_text(str(getattr(res, "text", "") or ""))
            if not text:
                continue
            embedding = self.speaker_extractor.extract(turn_clean) if self.speaker_extractor is not None else None
            segments.append(
                TranscriptSegment(
                    start_sec=win_start,
                    end_sec=max(win_end, win_start),
                    text=text,
                    embedding=embedding,
                )
            )
        return segments


def default_audio_backend(
    model: str = "mlx-community/whisper-large-v3-turbo",
    *,
    engine: str = "auto",
    language: str | None = None,
    vad_enabled: bool = True,
    speaker_model: Path | str | None = DEFAULT_SPEAKER_MODEL_PATH,
    diarization_model: Path | str | None = DEFAULT_DIARIZATION_SEG_MODEL_PATH,
    denoiser_model: Path | str | None = None,
    diarization_cluster_threshold: float = 0.62,
) -> tuple[AudioBackend, str]:
    """Select the best available local ASR backend (`qwen3` > `sensevoice` > `whisper` > `ambient_only`)."""
    engine_norm = (engine or "auto").strip().lower()
    if engine_norm in {"qwen3", "auto"} and has_mlx_qwen3_asr():
        qwen_model = (
            model
            if model and "qwen" in model.lower()
            else DEFAULT_QWEN3_ASR_MODEL
        )
        return (
            Qwen3ASRBackend(
                model=qwen_model,
                language=language or "zh",
                vad_enabled=vad_enabled,
                speaker_model=speaker_model,
                diarization_model=diarization_model,
                denoiser_model=denoiser_model,
                diarization_cluster_threshold=diarization_cluster_threshold,
            ),
            "qwen3",
        )
    if engine_norm in {"sensevoice", "auto"}:
        sv_dir = (
            Path(model).expanduser()
            if model and "whisper" not in model.lower() and "qwen" not in model.lower()
            else DEFAULT_SENSEVOICE_MODEL_DIR
        )
        if has_sensevoice_model(sv_dir):
            return (
                SherpaSenseVoiceBackend(
                    model_dir=sv_dir,
                    language=language or "zh",
                    vad_enabled=vad_enabled,
                    speaker_model=speaker_model,
                ),
                "sensevoice",
            )
    if has_mlx_whisper():
        return (
            MlxWhisperBackend(
                model=model,
                language=language,
                vad_enabled=vad_enabled,
                speaker_model=speaker_model,
            ),
            "transcribed",
        )
    return AcousticOnlyBackend(), "ambient_only"


class AudioChunkProcessor:
    """Processes archived `.m4a` chunks into append-only ambient + speech log entries.

    Computes all entries in memory first and writes them in a single atomic append so
    a mid-chunk error never leaves partial duplicate lines in `logs/YYYY-MM-DD.md`.
    """

    def __init__(
        self,
        data_dir: Path | str = Path("data"),
        *,
        backend: AudioBackend | None = None,
        voiceprints: VoiceprintStore | None = None,
        timeline: HealthTimeline | None = None,
        min_enroll_seconds: float = 3.0,
    ) -> None:
        self.data_dir = Path(data_dir)
        self.backend = backend or MlxWhisperBackend()
        self.voiceprints = voiceprints or VoiceprintStore(self.data_dir)
        self.store = AppendOnlyLogStore(self.data_dir)
        self.timeline = timeline or HealthTimeline(self.data_dir)
        self.min_enroll_seconds = min_enroll_seconds

    def _resolve_chunk_speakers(self, segments: list[TranscriptSegment]) -> dict[int, str]:
        """Resolve each diarized `local_speaker` ONCE per chunk using its pooled super-vector.

        Intentionally allows two over-split local clusters (e.g. same person speaking near vs
        slightly turned away) to unify onto the SAME existing global `SPK_xxx` whenever both
        match above `similarity_threshold`, eliminating artificial duplicate speaker IDs.
        """
        local_candidates: dict[int, tuple[float, tuple[float, ...]]] = {}
        for seg in segments:
            if seg.local_speaker is None or seg.embedding is None:
                continue
            dur = seg.speaker_total_sec if seg.speaker_total_sec is not None else max(0.0, seg.end_sec - seg.start_sec)
            prev = local_candidates.get(seg.local_speaker)
            if prev is None or dur > prev[0]:
                local_candidates[seg.local_speaker] = (dur, seg.embedding)

        resolved: dict[int, str] = {}
        for local_spk, (total_sec, emb) in sorted(
            local_candidates.items(),
            key=lambda kv: kv[1][0],
            reverse=True,
        ):
            allow_enroll = total_sec >= self.min_enroll_seconds
            spk_id, _, _ = self.voiceprints.match_or_enroll(
                emb,
                allow_enroll=allow_enroll,
            )
            resolved[local_spk] = spk_id
        return resolved

    def process_chunk(
        self,
        audio_path: Path,
        meta: dict[str, Any],
        *,
        include_ambient: bool = True,
    ) -> dict[str, Any]:
        started_str = str(meta.get("startedAt") or "")
        ended_str = str(meta.get("endedAt") or "")
        started_at = (
            datetime.fromisoformat(started_str.replace("Z", "+00:00"))
            if started_str
            else datetime.now().astimezone()
        )
        ended_at = (
            datetime.fromisoformat(ended_str.replace("Z", "+00:00"))
            if ended_str
            else started_at + timedelta(seconds=float(meta.get("durationSeconds", 300)))
        )

        rel_audio = (
            str(audio_path.relative_to(self.data_dir))
            if audio_path.is_relative_to(self.data_dir)
            else str(audio_path)
        )

        # Stage 1: run transcription BEFORE ambient summary so backend can pass speech_ratio.
        segments = self.backend.transcribe(audio_path)
        ambient = self.backend.analyze_ambient(audio_path) if include_ambient else None

        # Stage 2: resolve chunk-level diarized speakers once, then align biometrics & format blocks.
        chunk_speakers = self._resolve_chunk_speakers(segments)
        blocks: list[str] = []
        if ambient is not None:
            chunk_bio = self.timeline.format_window_biometrics(started_at, ended_at)
            blocks.append(
                AmbientEntry(
                    start=started_at,
                    end=ended_at,
                    description=ambient.description,
                    audio_ref=rel_audio,
                    biometrics=chunk_bio,
                ).to_markdown()
            )

        for seg in segments:
            seg_start = started_at + timedelta(seconds=seg.start_sec)
            seg_end = started_at + timedelta(seconds=max(seg.end_sec, seg.start_sec))

            if seg.speaker_id:
                speaker_id = seg.speaker_id
            elif seg.local_speaker is not None and seg.local_speaker in chunk_speakers:
                speaker_id = chunk_speakers[seg.local_speaker]
            elif seg.embedding is not None:
                speaker_id, _, _ = self.voiceprints.match_or_enroll(seg.embedding)
            else:
                speaker_id = "未知"

            seg_bio = self.timeline.format_window_biometrics(seg_start, seg_end)
            ref = f"{rel_audio}#{int(seg.start_sec)}s-{int(seg.end_sec)}s"
            blocks.append(
                SpeechEntry(
                    start=seg_start,
                    end=seg_end,
                    text=seg.text,
                    speaker_id=speaker_id,
                    audio_ref=ref,
                    biometrics=seg_bio,
                ).to_markdown()
            )

        # Stage 3: single atomic O_APPEND write so retries never produce partial duplicates.
        self.store.append_blocks(started_at.date(), blocks)

        return {
            "audio_ref": rel_audio,
            "ambient": ambient.description if ambient else None,
            "speech_segments": len(segments),
        }
