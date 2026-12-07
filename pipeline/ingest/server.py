"""FastAPI local ingest server for Tailscale / Cloudflare Tunnel real-time uploads."""

from __future__ import annotations

import argparse
import base64
import hmac
import json
import logging
from pathlib import Path
import queue
import threading
from typing import Any, Callable

from fastapi import FastAPI, Header, HTTPException, Request
import uvicorn
import yaml

from pipeline.audio.processor import AudioBackend, AudioChunkProcessor, default_audio_backend
from pipeline.audio.voiceprints import VoiceprintStore
from pipeline.ingest.crypto import open_combined
from pipeline.ingest.handler import IngestProcessor

logger = logging.getLogger("pa.ingest")


class AsyncAudioWorker:
    """Durable single-threaded background worker so `/ingest/audio` ACKs in <50ms.

    Prevents Cloudflare Tunnel 100s timeouts and lets iOS `URLSession.background` finish
    uploading batches in seconds while Apple Silicon GPU processes diarization + ASR serially.
    """

    def __init__(
        self,
        *,
        data_dir: Path | str,
        audio_proc: AudioChunkProcessor,
        ingest_proc: IngestProcessor,
    ) -> None:
        self.data_dir = Path(data_dir)
        self.audio_proc = audio_proc
        self.ingest_proc = ingest_proc
        self._ledger_path = self.data_dir / "raw" / ".pending_audio_queue.jsonl"
        self._lock = threading.Lock()
        self._pending_ids: set[str] = set()
        self._attempts: dict[str, int] = {}
        self.max_retries = 3
        self._q: queue.Queue[tuple[str, Path, dict[str, Any]]] = queue.Queue()
        self._stop = threading.Event()
        self._replay_pending()
        self._thread = threading.Thread(target=self._run_loop, name="pa-audio-worker", daemon=True)
        self._thread.start()

    def _rewrite_ledger_locked(self, keep_records: list[dict[str, Any]]) -> None:
        self._ledger_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._ledger_path.with_suffix(".jsonl.tmp")
        with open(tmp, "w", encoding="utf-8") as f:
            for rec in keep_records:
                f.write(json.dumps(rec, ensure_ascii=False) + "\n")
        tmp.replace(self._ledger_path)

    def _read_ledger_locked(self) -> list[dict[str, Any]]:
        if not self._ledger_path.exists():
            return []
        records: list[dict[str, Any]] = []
        for line in self._ledger_path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                records.append(json.loads(line))
            except json.JSONDecodeError:
                continue
        return records

    def _replay_pending(self) -> None:
        with self._lock:
            records = self._read_ledger_locked()
            valid: list[dict[str, Any]] = []
            for rec in records:
                item_id = str(rec.get("item_id") or "")
                audio_path = Path(str(rec.get("audio_path") or ""))
                meta = rec.get("meta") if isinstance(rec.get("meta"), dict) else {}
                if not item_id or not audio_path.is_file() or self.ingest_proc._is_duplicate(item_id):
                    continue
                if item_id in self._pending_ids:
                    continue
                self._pending_ids.add(item_id)
                valid.append(rec)
                self._q.put((item_id, audio_path, meta))
            if records != valid:
                self._rewrite_ledger_locked(valid)

    def enqueue(self, audio_path: Path, meta: dict[str, Any]) -> dict[str, Any]:
        item_id = str(meta.get("_pa_item_id") or meta.get("id") or audio_path.name)
        clean_meta = {k: v for k, v in meta.items() if k != "_pa_item_id"}
        with self._lock:
            if item_id in self._pending_ids or self.ingest_proc._is_duplicate(item_id):
                return {"queued": True, "already_queued": True, "item_id": item_id}
            self._pending_ids.add(item_id)
            self._ledger_path.parent.mkdir(parents=True, exist_ok=True)
            rec = {"item_id": item_id, "audio_path": str(audio_path), "meta": clean_meta}
            with open(self._ledger_path, "a", encoding="utf-8") as f:
                f.write(json.dumps(rec, ensure_ascii=False) + "\n")
            self._q.put((item_id, audio_path, clean_meta))
        return {"queued": True, "item_id": item_id}

    def _remove_from_ledger(self, item_id: str) -> None:
        with self._lock:
            self._pending_ids.discard(item_id)
            self._attempts.pop(item_id, None)
            records = [r for r in self._read_ledger_locked() if str(r.get("item_id") or "") != item_id]
            self._rewrite_ledger_locked(records)

    def _schedule_retry(self, item_id: str, audio_path: Path, meta: dict[str, Any], delay_sec: float) -> None:
        def _requeue() -> None:
            if self._stop.is_set():
                return
            with self._lock:
                if item_id in self._pending_ids:
                    self._q.put((item_id, audio_path, meta))

        timer = threading.Timer(delay_sec, _requeue)
        timer.daemon = True
        timer.start()

    def join(self, timeout: float = 10.0) -> None:
        self._q.join()

    def _run_loop(self) -> None:
        while not self._stop.is_set():
            try:
                item_id, audio_path, meta = self._q.get(timeout=0.5)
            except queue.Empty:
                continue
            try:
                if not self.ingest_proc._is_duplicate(item_id) and audio_path.is_file():
                    self.audio_proc.process_chunk(audio_path, meta)
                    self.ingest_proc._record_delivered(item_id)
                    if self.ingest_proc.auto_backup:
                        self.ingest_proc.backup.commit_snapshot(f"ingest(audio): {audio_path.name}")
                self._remove_from_ledger(item_id)
            except Exception:
                with self._lock:
                    attempt = self._attempts.get(item_id, 0) + 1
                    self._attempts[item_id] = attempt
                if attempt < self.max_retries and not self._stop.is_set():
                    delay = min(30.0, float(2 ** attempt))
                    logger.exception(
                        "Async audio processing failed for %s (%s) [attempt %d/%d]; retrying in %.1fs",
                        item_id,
                        audio_path,
                        attempt,
                        self.max_retries,
                        delay,
                    )
                    self._schedule_retry(item_id, audio_path, meta, delay)
                else:
                    logger.exception(
                        "Async audio processing permanently failed for %s (%s) after %d attempts",
                        item_id,
                        audio_path,
                        attempt,
                    )
                    with self._lock:
                        self._pending_ids.discard(item_id)
                        self._attempts.pop(item_id, None)
            finally:
                self._q.task_done()


def create_app(
    *,
    data_dir: Path | str = Path("data"),
    bearer_token: str = "",
    encryption_key_base64: str = "",
    auto_backup: bool = False,
    auto_process_audio: bool = True,
    async_audio_processing: bool = False,
    audio_backend: AudioBackend | None = None,
    asr_engine: str = "auto",
    asr_model: str = "moona3k/mlx-qwen3-asr-1.7b-8bit",
    language: str | None = None,
    vad_enabled: bool = True,
    speaker_model: str | Path | None = None,
    diarization_model: str | Path | None = None,
    denoiser_model: str | Path | None = None,
    diarization_cluster_threshold: float = 0.62,
    min_enroll_seconds: float = 5.0,
    voiceprint_similarity_threshold: float = 0.50,
    on_audio_archived: Callable[[Path, dict[str, Any]], Any] | None = None,
) -> FastAPI:
    app = FastAPI(title="Personal Agent Local Ingest Server", version="0.2.0")

    processor = IngestProcessor(
        data_dir=data_dir,
        auto_backup=auto_backup,
        on_audio_archived=on_audio_archived,
    )

    audio_worker: AsyncAudioWorker | None = None
    if on_audio_archived is None and auto_process_audio:
        backend = audio_backend
        if backend is None:
            backend_kwargs: dict[str, Any] = {
                "model": asr_model,
                "engine": asr_engine,
                "language": language,
                "vad_enabled": vad_enabled,
                "diarization_cluster_threshold": diarization_cluster_threshold,
            }
            if speaker_model is not None:
                backend_kwargs["speaker_model"] = speaker_model
            if diarization_model is not None:
                backend_kwargs["diarization_model"] = diarization_model
            if denoiser_model is not None:
                backend_kwargs["denoiser_model"] = denoiser_model
            backend, _ = default_audio_backend(**backend_kwargs)
        audio_proc = AudioChunkProcessor(
            data_dir=data_dir,
            backend=backend,
            voiceprints=VoiceprintStore(
                data_dir,
                similarity_threshold=voiceprint_similarity_threshold,
            ),
            timeline=processor.timeline,
            min_enroll_seconds=min_enroll_seconds,
        )
        if async_audio_processing:
            audio_worker = AsyncAudioWorker(
                data_dir=data_dir,
                audio_proc=audio_proc,
                ingest_proc=processor,
            )
            processor.on_audio_archived = audio_worker.enqueue
        else:
            processor.on_audio_archived = audio_proc.process_chunk
    app.state.audio_worker = audio_worker

    def _verify_auth(authorization: str | None) -> None:
        expected = bearer_token.strip()
        if not expected:
            return
        if not authorization or not authorization.startswith("Bearer "):
            raise HTTPException(status_code=401, detail="Missing Bearer token")
        provided = authorization[len("Bearer ") :].strip()
        if not hmac.compare_digest(provided, expected):
            raise HTTPException(status_code=403, detail="Invalid Bearer token")

    def _decode_body(raw_body: bytes, encrypted_header: str | None) -> bytes:
        if not encrypted_header:
            return raw_body
        if encrypted_header.lower() != "aes-256-gcm":
            raise HTTPException(status_code=400, detail=f"Unsupported cipher: {encrypted_header}")
        if not encryption_key_base64.strip():
            raise HTTPException(status_code=500, detail="Server encryption key is not configured")
        try:
            return open_combined(raw_body, encryption_key_base64)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Decryption failed: {exc}") from exc

    def _parse_meta(
        meta_b64: str | None,
        meta_encrypted_b64: str | None,
    ) -> dict[str, Any]:
        if meta_encrypted_b64:
            if not encryption_key_base64.strip():
                raise HTTPException(status_code=500, detail="Server encryption key is not configured")
            try:
                sealed = base64.b64decode(meta_encrypted_b64)
                plaintext = open_combined(sealed, encryption_key_base64)
                return json.loads(plaintext.decode("utf-8"))
            except Exception as exc:
                raise HTTPException(status_code=400, detail=f"Metadata decryption failed: {exc}") from exc
        if not meta_b64:
            return {}
        try:
            return json.loads(base64.b64decode(meta_b64).decode("utf-8"))
        except Exception as exc:
            logger.warning("Malformed X-PA-Meta-Base64 header ignored: %s", exc)
            return {}

    @app.get("/healthz")
    async def healthz() -> dict[str, str]:
        return {"status": "ok"}

    @app.post("/ingest/audio")
    async def ingest_audio(
        request: Request,
        authorization: str | None = Header(default=None),
        x_pa_item_id: str = Header(default=""),
        x_pa_filename: str = Header(default="chunk.m4a"),
        x_pa_meta_base64: str | None = Header(default=None),
        x_pa_meta_encrypted_base64: str | None = Header(default=None),
        x_pa_encrypted: str | None = Header(default=None),
    ) -> dict[str, Any]:
        _verify_auth(authorization)
        body = _decode_body(await request.body(), x_pa_encrypted)
        meta = _parse_meta(x_pa_meta_base64, x_pa_meta_encrypted_base64)
        item_id = x_pa_item_id or str(meta.get("id") or "")
        if audio_worker is not None and item_id:
            meta = {**meta, "_pa_item_id": item_id}
        return processor.ingest_audio(
            item_id=item_id,
            filename=x_pa_filename,
            payload=body,
            meta=meta,
        )

    @app.post("/ingest/marker")
    async def ingest_marker(
        request: Request,
        authorization: str | None = Header(default=None),
        x_pa_item_id: str = Header(default=""),
        x_pa_encrypted: str | None = Header(default=None),
    ) -> dict[str, Any]:
        _verify_auth(authorization)
        body = _decode_body(await request.body(), x_pa_encrypted)
        return processor.ingest_marker(item_id=x_pa_item_id, payload=body)

    @app.post("/ingest/health")
    async def ingest_health(
        request: Request,
        authorization: str | None = Header(default=None),
        x_pa_item_id: str = Header(default=""),
        x_pa_encrypted: str | None = Header(default=None),
    ) -> dict[str, Any]:
        _verify_auth(authorization)
        body = _decode_body(await request.body(), x_pa_encrypted)
        return processor.ingest_health(item_id=x_pa_item_id, payload=body)

    return app


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="pa-ingest", description="Run Personal Agent local ingest server.")
    parser.add_argument("--config", default="pipeline/config/local.yaml", help="Path to YAML config")
    parser.add_argument("--host", help="Override bind host")
    parser.add_argument("--port", type=int, help="Override bind port")
    args = parser.parse_args(argv)

    cfg: dict[str, Any] = {}
    cfg_path = Path(args.config)
    if cfg_path.exists():
        cfg = yaml.safe_load(cfg_path.read_text(encoding="utf-8")) or {}

    ingest_cfg = cfg.get("ingest") or {}
    audio_cfg = cfg.get("audio") or {}
    host = args.host or ingest_cfg.get("host") or "127.0.0.1"
    port = args.port or int(ingest_cfg.get("port") or 8765)

    app = create_app(
        data_dir=cfg.get("data_dir", "data"),
        bearer_token=ingest_cfg.get("bearer_token", ""),
        encryption_key_base64=ingest_cfg.get("encryption_key_base64", ""),
        auto_backup=bool(ingest_cfg.get("auto_git_backup", ingest_cfg.get("auto_backup", False))),
        auto_process_audio=bool(audio_cfg.get("auto_process", True)),
        async_audio_processing=bool(audio_cfg.get("async_processing", True)),
        asr_engine=str(audio_cfg.get("engine") or "auto"),
        asr_model=str(audio_cfg.get("asr_model") or "moona3k/mlx-qwen3-asr-1.7b-8bit"),
        language=audio_cfg.get("language"),
        vad_enabled=bool(audio_cfg.get("vad_enabled", True)),
        speaker_model=audio_cfg.get("speaker_model"),
        diarization_model=audio_cfg.get("diarization_model"),
        denoiser_model=audio_cfg.get("denoiser_model"),
        diarization_cluster_threshold=float(
            audio_cfg.get("diarization_cluster_threshold") or 0.62
        ),
        min_enroll_seconds=float(audio_cfg.get("min_enroll_seconds") or 5.0),
        voiceprint_similarity_threshold=float(
            audio_cfg.get("voiceprint_similarity_threshold") or 0.50
        ),
    )
    uvicorn.run(app, host=host, port=port)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
