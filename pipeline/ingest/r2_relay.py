"""Cloudflare R2 pull-and-delete (burn-after-reading) relay worker.

When MacBook is asleep/away, iPhone uploads AES-256-GCM encrypted objects to R2.
Once Mac wakes up, this worker pulls objects, decrypts locally, archives into `data/`,
and immediately deletes the remote R2 object so zero personal data lingers in the cloud.
"""

from __future__ import annotations

import base64
import json
from typing import Any, Protocol

from pipeline.ingest.crypto import open_combined
from pipeline.ingest.handler import IngestProcessor


class ObjectStorageClient(Protocol):
    """Minimal S3/R2 client protocol (matches boto3 S3 client, easy to mock in tests)."""

    def list_objects_v2(self, *, Bucket: str, Prefix: str = "") -> dict[str, Any]: ...
    def get_object(self, *, Bucket: str, Key: str) -> dict[str, Any]: ...
    def delete_object(self, *, Bucket: str, Key: str) -> dict[str, Any]: ...


class R2RelayWorker:
    """Pulls encrypted inbox items from Cloudflare R2, ingests locally, and deletes remotely."""

    def __init__(
        self,
        *,
        s3_client: ObjectStorageClient,
        bucket: str,
        processor: IngestProcessor,
        encryption_key_base64: str = "",
        delete_after_pull: bool = True,
    ) -> None:
        self.s3 = s3_client
        self.bucket = bucket
        self.processor = processor
        self.encryption_key_base64 = encryption_key_base64
        self.delete_after_pull = delete_after_pull

    def pull_once(self, prefix: str = "") -> list[dict[str, Any]]:
        listing = self.s3.list_objects_v2(Bucket=self.bucket, Prefix=prefix)
        contents = listing.get("Contents") or []
        results: list[dict[str, Any]] = []

        for obj in contents:
            key = obj["Key"]
            resp = self.s3.get_object(Bucket=self.bucket, Key=key)
            raw_bytes: bytes = resp["Body"].read()
            metadata: dict[str, str] = {
                k.lower(): v for k, v in (resp.get("Metadata") or {}).items()
            }

            if metadata.get("pa-encrypted", "").lower() == "aes-256-gcm":
                if not self.encryption_key_base64.strip():
                    raise ValueError(f"Object {key} is encrypted but no decryption key is configured")
                payload = open_combined(raw_bytes, self.encryption_key_base64)
            else:
                payload = raw_bytes

            kind = metadata.get("pa-kind") or self._infer_kind(key)
            item_id = metadata.get("pa-item-id") or key
            filename = metadata.get("pa-filename") or key.split("/")[-1]
            meta_enc_b64 = metadata.get("pa-meta-encrypted-base64")
            meta_b64 = metadata.get("pa-meta-base64")
            if meta_enc_b64:
                if not self.encryption_key_base64.strip():
                    raise ValueError(f"Object {key} has encrypted metadata but no key is configured")
                parsed_meta: dict[str, Any] = json.loads(
                    open_combined(base64.b64decode(meta_enc_b64), self.encryption_key_base64).decode("utf-8")
                )
            elif meta_b64:
                parsed_meta = json.loads(base64.b64decode(meta_b64).decode("utf-8"))
            else:
                parsed_meta = {}

            if kind == "audio":
                res = self.processor.ingest_audio(
                    item_id=item_id,
                    filename=filename,
                    payload=payload,
                    meta=parsed_meta,
                )
            elif kind == "marker":
                res = self.processor.ingest_marker(item_id=item_id, payload=payload)
            elif kind == "health":
                res = self.processor.ingest_health(item_id=item_id, payload=payload)
            else:
                continue

            if self.delete_after_pull:
                self.s3.delete_object(Bucket=self.bucket, Key=key)
            results.append({"key": key, "deleted": self.delete_after_pull, **res})

        return results

    @staticmethod
    def _infer_kind(key: str) -> str:
        lower = key.lower()
        if lower.endswith(".m4a") or "/audio/" in lower:
            return "audio"
        if "marker" in lower:
            return "marker"
        if "health" in lower:
            return "health"
        return "unknown"
