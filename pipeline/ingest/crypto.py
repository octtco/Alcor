"""Wire-compatible AES-256-GCM envelope crypto matching Apple CryptoKit.

Wire format (same as `CryptoKit.AES.GCM.SealedBox.combined`):
    nonce (12 bytes) || ciphertext || tag (16 bytes)
"""

from __future__ import annotations

import base64
import os

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

NONCE_SIZE = 12
KEY_SIZE = 32
MIN_COMBINED_SIZE = NONCE_SIZE + 16


def _decode_key(base64_key: str) -> bytes:
    raw = base64.b64decode(base64_key.strip(), validate=True)
    if len(raw) != KEY_SIZE:
        raise ValueError(f"AES-256 key must be 32 bytes, got {len(raw)}")
    return raw


def generate_base64_key() -> str:
    return base64.b64encode(os.urandom(KEY_SIZE)).decode("ascii")


def seal_combined(plaintext: bytes, base64_key: str) -> bytes:
    key = _decode_key(base64_key)
    nonce = os.urandom(NONCE_SIZE)
    ct_and_tag = AESGCM(key).encrypt(nonce, plaintext, None)
    return nonce + ct_and_tag


def open_combined(combined: bytes, base64_key: str) -> bytes:
    if len(combined) < MIN_COMBINED_SIZE:
        raise ValueError("Encrypted payload too short to be valid AES-GCM combined box")
    key = _decode_key(base64_key)
    nonce = combined[:NONCE_SIZE]
    ct_and_tag = combined[NONCE_SIZE:]
    return AESGCM(key).decrypt(nonce, ct_and_tag, None)
