from __future__ import annotations

import hashlib
import hmac
import secrets

KEY_PREFIX = "jz_"
KEY_BYTES = 24
SESSION_BYTES = 32


def generate_key() -> str:
    return KEY_PREFIX + secrets.token_urlsafe(KEY_BYTES)

def generate_session_token() -> str:
    return secrets.token_urlsafe(SESSION_BYTES)

def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()

def keys_equal(a: str, b: str) -> bool:
    return hmac.compare_digest(a.encode("utf-8"), b.encode("utf-8"))

def generate_user_id() -> str:
    return "u_" + secrets.token_hex(6)

def generate_song_id() -> str:
    return "s_" + secrets.token_hex(6)

def generate_calendar_id() -> str:
    return "c_" + secrets.token_hex(6)
