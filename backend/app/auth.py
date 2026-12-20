"""Unified server-side authentication & role-based authorization for AstroLink.

Supports two operating modes (and hybrid deployments):
1. Cloud Mode (Firebase Auth):
   Enabled when ASTROLINK_FIREBASE_PROJECT_ID or FIREBASE_PROJECT_ID is set.
   Verifies Firebase ID tokens server-side (RS256 signature against Google's
   public X.509 certificates, expiration, issued-at, issuer, audience, subject).
2. Local Field Mode (Offline Bearer Token):
   Uses ASTROLINK_API_TOKEN when configured. If neither Firebase nor
   ASTROLINK_API_TOKEN is configured, fails closed by generating a per-run
   high-entropy session token via secrets.token_urlsafe(32).

Role separation:
- Observer routes require any valid authenticated principal (Firebase user or
  local observer token).
- Administrative routes (feedback triage/export/clear, license activate/deactivate)
  require an admin principal: either ASTROLINK_ADMIN_TOKEN (constant-time
  compared) or a Firebase ID token with an explicit admin claim (admin=true or
  role="admin") or configured admin UID/email.
"""

from __future__ import annotations

import base64
import hmac
import json
import logging
import os
import re
import secrets
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, Optional, Set, Tuple

import httpx
from cryptography import x509
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from fastapi import Depends, HTTPException, Request, WebSocket, status

logger = logging.getLogger("astrolink.auth")

GOOGLE_FIREBASE_CERTS_URL = (
    "https://www.googleapis.com/robot/v1/metadata/x509/"
    "securetoken@system.gserviceaccount.com"
)
WS_TICKET_TTL_SECONDS = 60.0
MAX_ACTIVE_WS_TICKETS = 512


@dataclass(frozen=True)
class AuthPrincipal:
    """Authenticated caller identity attached to HTTP and WebSocket requests."""

    subject: str
    auth_mode: str  # "firebase" | "local_token" | "admin_token"
    is_admin: bool = False
    email: Optional[str] = None
    claims: Dict[str, Any] = field(default_factory=dict)


def _b64url_decode(segment: str) -> bytes:
    """Decodes an unpadded Base64URL string safely."""
    padded = segment + "=" * ((4 - len(segment) % 4) % 4)
    return base64.urlsafe_b64decode(padded.encode("ascii"))


def _parse_max_age(cache_control: str) -> float:
    """Extracts max-age seconds from a Cache-Control header."""
    match = re.search(r"max-age=(\d+)", cache_control or "")
    if match:
        return float(max(60, int(match.group(1))))
    return 3600.0


def _parse_csv_env(name: str) -> Set[str]:
    """Parses a comma-separated environment variable into a stripped set."""
    raw = os.environ.get(name, "").strip()
    if not raw:
        return set()
    return {item.strip() for item in raw.split(",") if item.strip()}


class FirebaseTokenVerifier:
    """Verifies Firebase ID tokens (RS256 JWTs) against Google's X.509 certs."""

    def __init__(
        self,
        cert_fetcher: Optional[Callable[[], Tuple[Dict[str, str], float]]] = None,
    ) -> None:
        self._lock = threading.Lock()
        self._certs: Dict[str, str] = {}
        self._certs_expiry: float = 0.0
        self._cert_fetcher = cert_fetcher or self._fetch_google_certs

    def _fetch_google_certs(self) -> Tuple[Dict[str, str], float]:
        """Fetches Google's public X.509 certificates for Firebase Auth."""
        response = httpx.get(GOOGLE_FIREBASE_CERTS_URL, timeout=5.0)
        response.raise_for_status()
        certs = response.json()
        if not isinstance(certs, dict):
            raise ValueError("Unexpected Firebase certificate response format")
        max_age = _parse_max_age(response.headers.get("cache-control", ""))
        return {str(k): str(v) for k, v in certs.items()}, time.time() + max_age

    def _get_certificate_pem(self, kid: str) -> Optional[str]:
        """Returns the PEM X.509 certificate for a key ID, refreshing cache if needed."""
        now = time.time()
        with self._lock:
            if now < self._certs_expiry and kid in self._certs:
                return self._certs[kid]

        # Refresh certificates outside lock or under lock to prevent stampede
        with self._lock:
            now = time.time()
            if now < self._certs_expiry and kid in self._certs:
                return self._certs[kid]
            try:
                certs, expiry = self._cert_fetcher()
                self._certs = certs
                self._certs_expiry = expiry
                return self._certs.get(kid)
            except Exception as exc:
                logger.warning("Failed to refresh Firebase public certificates: %s", type(exc).__name__)
                return self._certs.get(kid)

    def set_certificates_for_testing(self, certs: Dict[str, str], ttl_seconds: float = 3600.0) -> None:
        """Injects X.509 PEM certificates for offline unit tests."""
        with self._lock:
            self._certs = dict(certs)
            self._certs_expiry = time.time() + ttl_seconds

    def clear_cache(self) -> None:
        """Clears cached certificates."""
        with self._lock:
            self._certs = {}
            self._certs_expiry = 0.0

    def verify(self, token: str, project_id: str) -> Optional[AuthPrincipal]:
        """Verifies a Firebase ID token's signature and standard claims."""
        if not token or not project_id:
            return None

        parts = token.split(".")
        if len(parts) != 3:
            return None

        header_b64, payload_b64, sig_b64 = parts
        try:
            header = json.loads(_b64url_decode(header_b64).decode("utf-8"))
            payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
            signature = _b64url_decode(sig_b64)
        except Exception:
            return None

        if not isinstance(header, dict) or not isinstance(payload, dict):
            return None

        # Enforce RS256 and key ID per Firebase ID token verification specification
        if header.get("alg") != "RS256":
            return None
        kid = header.get("kid")
        if not isinstance(kid, str) or not kid:
            return None

        cert_pem = self._get_certificate_pem(kid)
        if not cert_pem:
            return None

        # Verify cryptographic RSA-SHA256 signature
        try:
            cert = x509.load_pem_x509_certificate(cert_pem.encode("utf-8"))
            public_key = cert.public_key()
            if not isinstance(public_key, rsa.RSAPublicKey):
                return None
            signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
            public_key.verify(
                signature,
                signing_input,
                padding.PKCS1v15(),
                hashes.SHA256(),
            )
        except (InvalidSignature, ValueError, TypeError):
            return None

        # Validate standard Firebase ID token claims
        now = time.time()
        exp = payload.get("exp")
        iat = payload.get("iat")
        auth_time = payload.get("auth_time")
        aud = payload.get("aud")
        iss = payload.get("iss")
        sub = payload.get("sub")

        if not isinstance(exp, (int, float)) or exp <= now:
            return None
        if not isinstance(iat, (int, float)) or iat > now + 60:
            return None
        if auth_time is not None and (not isinstance(auth_time, (int, float)) or auth_time > now + 60):
            return None
        if aud != project_id:
            return None
        expected_issuer = f"https://securetoken.google.com/{project_id}"
        if iss != expected_issuer:
            return None
        if not isinstance(sub, str) or not sub.strip() or len(sub) > 128:
            return None

        email = payload.get("email") if isinstance(payload.get("email"), str) else None
        email_verified = bool(payload.get("email_verified", False))

        admin_uids = _parse_csv_env("ASTROLINK_ADMIN_UIDS")
        admin_emails = {e.lower() for e in _parse_csv_env("ASTROLINK_ADMIN_EMAILS")}
        is_admin = bool(
            payload.get("admin") is True
            or payload.get("role") == "admin"
            or sub in admin_uids
            or (email is not None and email_verified and email.lower() in admin_emails)
        )

        return AuthPrincipal(
            subject=sub,
            auth_mode="firebase",
            is_admin=is_admin,
            email=email,
            claims=payload,
        )


class AuthManager:
    """Manages unified Firebase & local bearer token authentication and WS tickets."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._generated_local_token: str = secrets.token_urlsafe(32)
        self._ws_tickets: Dict[str, Tuple[AuthPrincipal, float]] = {}
        self.firebase_verifier = FirebaseTokenVerifier()

    @staticmethod
    def get_firebase_project_id() -> Optional[str]:
        """Returns configured Firebase project ID if cloud auth mode is enabled."""
        project_id = (
            os.environ.get("ASTROLINK_FIREBASE_PROJECT_ID")
            or os.environ.get("FIREBASE_PROJECT_ID")
            or ""
        ).strip()
        return project_id or None

    @staticmethod
    def get_configured_api_token() -> Optional[str]:
        """Returns explicitly configured local observer API token, if any."""
        token = os.environ.get("ASTROLINK_API_TOKEN", "").strip()
        return token or None

    @staticmethod
    def get_configured_admin_token() -> Optional[str]:
        """Returns explicitly configured administrative bearer token, if any."""
        token = os.environ.get("ASTROLINK_ADMIN_TOKEN", "").strip()
        return token or None

    def get_local_token(self) -> Optional[str]:
        """Returns the active local observer token (explicit or fail-closed per-run).

        If Firebase cloud mode is enabled without ASTROLINK_API_TOKEN, returns None
        so cloud deployments do not accept an unintended local fallback token.
        """
        explicit = self.get_configured_api_token()
        if explicit:
            return explicit
        if self.get_firebase_project_id():
            return None
        return self._generated_local_token

    def describe_mode(self) -> str:
        """Returns a non-sensitive description of the active authentication mode."""
        fb = self.get_firebase_project_id()
        explicit = self.get_configured_api_token()
        if fb and explicit:
            return "hybrid (Firebase ID token + local bearer token)"
        if fb:
            return "cloud (Firebase ID token)"
        if explicit:
            return "local (configured ASTROLINK_API_TOKEN)"
        return "local (fail-closed per-run session token)"

    @staticmethod
    def extract_bearer_token(auth_header: Optional[str]) -> Optional[str]:
        """Extracts token from an HTTP Authorization: Bearer <token> header."""
        if not auth_header:
            return None
        parts = auth_header.strip().split(" ", 1)
        if len(parts) != 2 or parts[0].lower() != "bearer":
            return None
        token = parts[1].strip()
        return token or None

    def verify_bearer_token(self, token: Optional[str]) -> Optional[AuthPrincipal]:
        """Verifies a bearer token against admin token, local token, or Firebase JWT."""
        if not token:
            return None

        token_bytes = token.encode("utf-8")

        # 1. Admin bearer token (constant-time comparison)
        admin_token = self.get_configured_admin_token()
        if admin_token and hmac.compare_digest(token_bytes, admin_token.encode("utf-8")):
            return AuthPrincipal(
                subject="local-admin",
                auth_mode="admin_token",
                is_admin=True,
            )

        # 2. Local observer bearer token (constant-time comparison)
        local_token = self.get_local_token()
        if local_token and hmac.compare_digest(token_bytes, local_token.encode("utf-8")):
            return AuthPrincipal(
                subject="local-observer",
                auth_mode="local_token",
                is_admin=False,
            )

        # 3. Firebase ID token (when Firebase cloud mode is enabled)
        project_id = self.get_firebase_project_id()
        if project_id:
            return self.firebase_verifier.verify(token, project_id)

        return None

    def issue_ws_ticket(self, principal: AuthPrincipal, ttl_seconds: float = WS_TICKET_TTL_SECONDS) -> str:
        """Issues a short-lived, single-use opaque ticket for WebSocket handshakes."""
        ticket = secrets.token_urlsafe(32)
        now = time.time()
        expires_at = now + max(1.0, float(ttl_seconds))
        with self._lock:
            # Prune expired tickets
            expired = [k for k, (_, exp) in self._ws_tickets.items() if exp <= now]
            for k in expired:
                self._ws_tickets.pop(k, None)
            # Cap stored ticket count
            if len(self._ws_tickets) >= MAX_ACTIVE_WS_TICKETS:
                oldest_key = min(self._ws_tickets.items(), key=lambda item: item[1][1])[0]
                self._ws_tickets.pop(oldest_key, None)
            self._ws_tickets[ticket] = (principal, expires_at)
        return ticket

    def consume_ws_ticket(self, ticket: Optional[str]) -> Optional[AuthPrincipal]:
        """Consumes a single-use WebSocket ticket and returns its principal if valid."""
        if not ticket:
            return None
        now = time.time()
        with self._lock:
            entry = self._ws_tickets.pop(ticket, None)
        if not entry:
            return None
        principal, expires_at = entry
        if expires_at <= now:
            return None
        return principal

    def authenticate_websocket(self, websocket: WebSocket) -> Optional[AuthPrincipal]:
        """Authenticates a WebSocket handshake via Authorization header or short-lived ticket."""
        auth_header = websocket.headers.get("authorization")
        bearer = self.extract_bearer_token(auth_header)
        if bearer:
            principal = self.verify_bearer_token(bearer)
            if principal is not None:
                return principal

        ticket = websocket.query_params.get("ticket")
        if ticket:
            return self.consume_ws_ticket(ticket)

        return None


auth_manager = AuthManager()


async def require_auth(request: Request) -> AuthPrincipal:
    """FastAPI dependency enforcing authenticated observer or admin access."""
    token = auth_manager.extract_bearer_token(request.headers.get("authorization"))
    principal = auth_manager.verify_bearer_token(token)
    if principal is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return principal


async def require_admin(principal: AuthPrincipal = Depends(require_auth)) -> AuthPrincipal:
    """FastAPI dependency enforcing administrative privileges."""
    if not principal.is_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Administrator privileges required",
        )
    return principal
