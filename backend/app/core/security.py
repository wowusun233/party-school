"""JWT token creation / verification and password hashing utilities."""

from datetime import datetime, timedelta, timezone
from typing import Any

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerificationError

from app.config import settings

# ── Password hashing ──────────────────────────────────────────────────────────

pwd_context = PasswordHasher()


def verify_password(plain: str, hashed: str) -> bool:
    """Return ``True`` when *plain* matches the *hashed* password."""
    try:
        return pwd_context.verify(hashed, plain)
    except VerificationError:
        return False


def hash_password(plain: str) -> str:
    """Return an Argon2 hash of *plain*."""
    return pwd_context.hash(plain)


# ── JWT helpers ───────────────────────────────────────────────────────────────


def _encode_token(data: dict[str, Any], expires_delta: timedelta) -> str:
    """Encode *data* into a signed JWT string with an ``exp`` claim."""
    to_encode = data.copy()
    now = datetime.now(timezone.utc)
    to_encode.update({"iat": now, "exp": now + expires_delta})
    return jwt.encode(
        to_encode,
        settings.JWT_SECRET_KEY,
        algorithm=settings.JWT_ALGORITHM,
    )


def create_access_token(
    data: dict[str, Any],
    expires_delta: timedelta | None = None,
) -> str:
    """Create a short-lived access token."""
    delta = expires_delta or timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    return _encode_token(data, delta)


def create_refresh_token(data: dict[str, Any]) -> str:
    """Create a long-lived refresh token."""
    delta = timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS)
    return _encode_token(data, delta)


def decode_token(token: str) -> dict[str, Any]:
    """Decode and validate a JWT *token*.

    Raises :class:`jwt.ExpiredSignatureError` or :class:`jwt.InvalidTokenError`
    on failure so callers can translate to the appropriate HTTP exception.
    """
    return jwt.decode(
        token,
        settings.JWT_SECRET_KEY,
        algorithms=[settings.JWT_ALGORITHM],
    )
