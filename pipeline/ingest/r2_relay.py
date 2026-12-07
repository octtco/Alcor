"""Cloudflare R2 pull-and-delete (burn-after-reading) relay worker.

When MacBook is asleep/away, iPhone uploads AES-256-GCM encrypted objects to R2.
Once Mac wakes up, this worker pulls objects, decrypts locally, archives into `data/`,
and immediately deletes the remote R2 object so zero personal data lingers in the cloud.
"""

from __future__ import annotations

import argparse
import base64
import json
from pathlib import Path
import time
from typing import Any, Protocol

import yaml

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


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="pa-r2-pull",
        description="Pull encrypted inbox items from Cloudflare R2, ingest locally, and burn-after-reading.",
    )
    parser.add_argument("--config", default="pipeline/config/local.yaml", help="Path to YAML config")
    parser.add_argument("--prefix", default="", help="Optional R2 key prefix")
    parser.add_argument("--once", action="store_true", help="Pull once and exit instead of polling")
    args = parser.parse_args(argv)

    cfg_path = Path(args.config)
    cfg: dict[str, Any] = yaml.safe_load(cfg_path.read_text(encoding="utf-8")) if cfg_path.exists() else {}
    r2_cfg = cfg.get("r2_relay") or {}
    ingest_cfg = cfg.get("ingest") or {}
    if not r2_cfg.get("enabled"):
        print("r2_relay.enabled is false; nothing to pull.")
        return 0

    try:
        import boto3  # type: ignore[import-not-found]
    except ImportError as exc:
        raise SystemExit("boto3 is required for pa-r2-pull (`pip install -e '.[r2]'`).") from exc

    endpoint_url = str(r2_cfg.get("endpoint_url") or "").strip()
    bucket = str(r2_cfg.get("bucket") or "").strip()
    if not endpoint_url or not bucket:
        raise SystemExit("r2_relay.endpoint_url and r2_relay.bucket must be configured.")

    s3 = boto3.client(
        "s3",
        endpoint_url=endpoint_url,
        aws_access_key_id=str(r2_cfg.get("access_key_id") or ""),
        aws_secret_access_key=str(r2_cfg.get("secret_access_key") or ""),
        region_name="auto",
    )
    processor = IngestProcessor(
        data_dir=cfg.get("data_dir", "data"),
        auto_backup=bool(ingest_cfg.get("auto_git_backup", ingest_cfg.get("auto_backup", False))),
    )
    worker = R2RelayWorker(
        s3_client=s3,
        bucket=bucket,
        processor=processor,
        encryption_key_base64=str(ingest_cfg.get("encryption_key_base64") or ""),
        delete_after_pull=bool(r2_cfg.get("delete_after_pull", True)),
    )
    poll_sec = max(5, int(r2_cfg.get("poll_interval_seconds") or 60))
    while True:
        pulled = worker.pull_once(prefix=args.prefix)
        if pulled:
            print(f"Pulled and ingested {len(pulled)} item(s) from R2.")
        if args.once:
            return 0
        time.sleep(poll_sec)


if __name__ == "__main__":
    raise SystemExit(main())
