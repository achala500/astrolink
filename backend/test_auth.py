"""Comprehensive authentication & authorization tests for AstroLink.

Covers:
1. Public allowlist endpoints (/api/health, captive portal probes) accessible without auth.
2. All protected /api/* routes reject unauthenticated and invalid-token requests with HTTP 401.
3. Role separation: standard observer tokens get HTTP 403 on admin routes, while
   ASTROLINK_ADMIN_TOKEN and Firebase admin claims succeed.
4. WebSocket /ws rejects unauthenticated connections with policy code 1008 before
   telemetry or command execution, and accepts valid Bearer headers or single-use tickets.
5. Firebase ID token verification (RS256 signature, exp, iat, aud, iss, sub, admin claim).
6. Fail-closed random token generation when no env credentials are configured.
7. Camera agent attaches Authorization: Bearer header on upload and pairing calls.
"""

from __future__ import annotations

import base64
import datetime
import json
import sys
import time
from pathlib import Path
from typing import Any, Dict, Tuple
from unittest.mock import MagicMock, patch

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.x509.oid import NameOID
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from backend.app.auth import AuthManager, auth_manager
from backend.app.main import app, session


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _generate_rsa_cert_and_key() -> Tuple[rsa.RSAPrivateKey, str]:
    """Generates an ephemeral RSA-2048 private key and self-signed PEM X.509 certificate."""
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = issuer = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "astrolink-test-firebase")])
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(private_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=5))
        .not_valid_after(now + datetime.timedelta(days=1))
        .sign(private_key, hashes.SHA256())
    )
    cert_pem = cert.public_bytes(serialization.Encoding.PEM).decode("ascii")
    return private_key, cert_pem


def _sign_rs256_jwt(private_key: rsa.RSAPrivateKey, header: Dict[str, Any], payload: Dict[str, Any]) -> str:
    header_b64 = _b64url_encode(json.dumps(header, separators=(",", ":")).encode("utf-8"))
    payload_b64 = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
    signature = private_key.sign(signing_input, padding.PKCS1v15(), hashes.SHA256())
    return f"{header_b64}.{payload_b64}.{_b64url_encode(signature)}"


@pytest.fixture()
def client() -> TestClient:
    with TestClient(app) as test_client:
        yield test_client


def test_public_allowlist_accessible_without_auth(client: TestClient) -> None:
    """Health check and captive portal probes must remain publicly accessible."""
    health = client.get("/api/health")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"

    for path in ("/hotspot-detect.html", "/canonical.html", "/generate_204", "/ncsi.txt"):
        resp = client.get(path)
        assert resp.status_code == 204


def test_fail_closed_generates_high_entropy_token_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    """When neither Firebase nor ASTROLINK_API_TOKEN is set, a random per-run token is generated."""
    monkeypatch.delenv("ASTROLINK_API_TOKEN", raising=False)
    monkeypatch.delenv("ASTROLINK_FIREBASE_PROJECT_ID", raising=False)
    monkeypatch.delenv("FIREBASE_PROJECT_ID", raising=False)
    monkeypatch.delenv("ASTROLINK_ADMIN_TOKEN", raising=False)

    mgr = AuthManager()
    token = mgr.get_local_token()
    assert token is not None
    assert len(token) >= 32
    assert mgr.verify_bearer_token(None) is None
    assert mgr.verify_bearer_token("wrong-token") is None
    principal = mgr.verify_bearer_token(token)
    assert principal is not None
    assert principal.auth_mode == "local_token"
    assert principal.is_admin is False


def test_all_protected_api_routes_reject_unauthenticated_with_401(client: TestClient) -> None:
    """Every non-public /api/* route must return HTTP 401 without valid credentials."""
    protected_calls = [
        ("GET", "/api/status", {}),
        ("POST", "/api/reset", {}),
        ("GET", "/api/license", {}),
        ("POST", "/api/license/activate", {"json": {"key": "dummy"}}),
        ("POST", "/api/license/deactivate", {}),
        ("GET", "/api/camera/detect", {}),
        ("GET", "/api/camera/status", {}),
        ("GET", "/api/calibration/status", {}),
        ("POST", "/api/calibration/clear", {"json": {"frame_type": "all"}}),
        ("POST", "/api/session/metadata", {"json": {"objectName": "M31"}}),
        ("POST", "/api/reprocess", {"json": {"contrast": 0.1}}),
        ("POST", "/api/auto-enhance", {}),
        ("POST", "/api/pair/create", {"json": {}}),
        ("POST", "/api/pair/join", {"json": {"code": "ABC123"}}),
        ("GET", "/api/pair/status", {}),
        ("POST", "/api/hardware/probe-network", {"json": {"host": "127.0.0.1"}}),
        ("POST", "/api/hardware/mount/connect", {"json": {"host": "127.0.0.1"}}),
        ("GET", "/api/hardware/mount/status", {}),
        ("POST", "/api/hardware/mount/slew", {"json": {"raHours": 5.5, "decDeg": -5.4}}),
        ("GET", "/api/download/camera-agent", {}),
        ("GET", "/api/preview/reference", {}),
        ("GET", "/api/inspect/star?x=10&y=10", {}),
        ("GET", "/api/export", {}),
        ("POST", "/api/feedback", {"json": {"message": "test bug"}}),
        ("GET", "/api/feedback", {}),
        ("GET", "/api/feedback/export", {}),
        ("POST", "/api/feedback/track", {"json": {"ids": []}}),
        ("POST", "/api/feedback/update", {"json": {"id": "fb-1", "status": "resolved"}}),
        ("POST", "/api/feedback/clear", {}),
        ("GET", "/api/feedback/attachment/missing.png", {}),
        ("POST", "/api/auth/ws-ticket", {}),
    ]

    for method, path, kwargs in protected_calls:
        resp_unauth = client.request(method, path, **kwargs)
        assert resp_unauth.status_code == 401, f"{method} {path} returned {resp_unauth.status_code} without auth"
        assert resp_unauth.headers.get("www-authenticate") == "Bearer"

        resp_bad = client.request(
            method,
            path,
            headers={"Authorization": "Bearer invalid-token-value"},
            **kwargs,
        )
        assert resp_bad.status_code == 401, f"{method} {path} returned {resp_bad.status_code} with invalid token"


def test_role_separation_observer_vs_admin_token(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Standard observer token must get HTTP 403 on admin routes; ASTROLINK_ADMIN_TOKEN succeeds."""
    observer_token = "observer-field-secret-token-1234567890"
    admin_token = "admin-maintainer-secret-token-0987654321"
    monkeypatch.setenv("ASTROLINK_API_TOKEN", observer_token)
    monkeypatch.setenv("ASTROLINK_ADMIN_TOKEN", admin_token)
    monkeypatch.delenv("ASTROLINK_FIREBASE_PROJECT_ID", raising=False)
    monkeypatch.delenv("FIREBASE_PROJECT_ID", raising=False)

    obs_headers = {"Authorization": f"Bearer {observer_token}"}
    adm_headers = {"Authorization": f"Bearer {admin_token}"}

    # Observer can submit feedback and read status/license
    r_status = client.get("/api/status", headers=obs_headers)
    assert r_status.status_code == 200

    r_sub = client.post("/api/feedback", json={"message": "Tracking drift report"}, headers=obs_headers)
    assert r_sub.status_code == 200
    fb_id = r_sub.json()["feedback_id"]

    # Observer must be blocked (HTTP 403) from all 6 admin routes
    admin_routes = [
        ("GET", "/api/feedback", {}),
        ("GET", "/api/feedback/export", {}),
        ("POST", "/api/feedback/update", {"json": {"id": fb_id, "status": "resolved"}}),
        ("POST", "/api/feedback/clear", {}),
        ("POST", "/api/license/activate", {"json": {"key": "invalid-key"}}),
        ("POST", "/api/license/deactivate", {}),
    ]
    for method, path, kwargs in admin_routes:
        resp = client.request(method, path, headers=obs_headers, **kwargs)
        assert resp.status_code == 403, f"Observer unexpectedly got {resp.status_code} on {method} {path}"

    # Admin token succeeds on admin routes
    assert client.get("/api/feedback", headers=adm_headers).status_code == 200
    assert client.get("/api/feedback/export", headers=adm_headers).status_code == 200
    assert client.post(
        "/api/feedback/update",
        json={"id": fb_id, "status": "resolved"},
        headers=adm_headers,
    ).status_code == 200
    assert client.post("/api/feedback/clear", headers=adm_headers).status_code == 200
    assert client.post("/api/license/deactivate", headers=adm_headers).status_code == 200


def test_websocket_auth_rejection_and_single_use_tickets(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Unauthenticated WS closes with 1008 before telemetry; header and single-use tickets work."""
    observer_token = "ws-observer-secret-token-1234567890"
    monkeypatch.setenv("ASTROLINK_API_TOKEN", observer_token)
    monkeypatch.delenv("ASTROLINK_FIREBASE_PROJECT_ID", raising=False)
    monkeypatch.delenv("FIREBASE_PROJECT_ID", raising=False)

    # 1. Unauthenticated connection rejected with 1008
    with pytest.raises(WebSocketDisconnect) as exc_info:
        with client.websocket_connect("/ws") as ws:
            ws.receive_text()
    assert exc_info.value.code == 1008

    # 2. Invalid bearer token rejected with 1008
    with pytest.raises(WebSocketDisconnect) as exc_bad:
        with client.websocket_connect("/ws", headers={"Authorization": "Bearer wrong"}) as ws:
            ws.receive_text()
    assert exc_bad.value.code == 1008

    # 3. Invalid ticket rejected with 1008
    with pytest.raises(WebSocketDisconnect) as exc_ticket:
        with client.websocket_connect("/ws?ticket=bogus-ticket") as ws:
            ws.receive_text()
    assert exc_ticket.value.code == 1008

    # 4. Short-lived single-use ticket succeeds once, then cannot be reused
    obs_headers = {"Authorization": f"Bearer {observer_token}"}
    ticket_resp = client.post("/api/auth/ws-ticket", headers=obs_headers)
    assert ticket_resp.status_code == 200
    ticket = ticket_resp.json()["ticket"]
    assert ticket

    with client.websocket_connect(f"/ws?ticket={ticket}") as ws:
        msg = ws.receive_json()
        assert msg["type"] == "telemetry"
        ws.send_text("ping")
        assert ws.receive_text() == "pong"

    # Reusing the same ticket must fail with 1008
    with pytest.raises(WebSocketDisconnect) as exc_reuse:
        with client.websocket_connect(f"/ws?ticket={ticket}") as ws:
            ws.receive_text()
    assert exc_reuse.value.code == 1008


def test_firebase_id_token_verification_and_admin_claims(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verifies RS256 Firebase ID token signature, expiry, issuer, audience, and admin claims."""
    project_id = "astrolink-cloud-prod"
    kid = "test-key-id-1"
    private_key, cert_pem = _generate_rsa_cert_and_key()
    other_key, _ = _generate_rsa_cert_and_key()

    monkeypatch.setenv("ASTROLINK_FIREBASE_PROJECT_ID", project_id)
    monkeypatch.delenv("ASTROLINK_API_TOKEN", raising=False)
    monkeypatch.delenv("ASTROLINK_ADMIN_TOKEN", raising=False)
    auth_manager.firebase_verifier.set_certificates_for_testing({kid: cert_pem})

    now = int(time.time())
    base_claims = {
        "aud": project_id,
        "iss": f"https://securetoken.google.com/{project_id}",
        "sub": "firebase-uid-observer-1",
        "iat": now - 10,
        "auth_time": now - 10,
        "exp": now + 3600,
        "email": "observer@example.com",
        "email_verified": True,
    }
    valid_header = {"alg": "RS256", "kid": kid, "typ": "JWT"}

    # 1. Valid observer Firebase ID token -> 200 on observer route, 403 on admin route
    observer_jwt = _sign_rs256_jwt(private_key, valid_header, base_claims)
    assert client.get("/api/status", headers={"Authorization": f"Bearer {observer_jwt}"}).status_code == 200
    assert client.get("/api/feedback", headers={"Authorization": f"Bearer {observer_jwt}"}).status_code == 403

    # 2. Valid admin Firebase ID token (custom claim admin=True) -> 200 on admin route
    admin_claims = {**base_claims, "sub": "firebase-uid-admin-1", "admin": True}
    admin_jwt = _sign_rs256_jwt(private_key, valid_header, admin_claims)
    assert client.get("/api/feedback", headers={"Authorization": f"Bearer {admin_jwt}"}).status_code == 200

    # 3. Expired token -> 401
    expired_jwt = _sign_rs256_jwt(private_key, valid_header, {**base_claims, "exp": now - 5})
    assert client.get("/api/status", headers={"Authorization": f"Bearer {expired_jwt}"}).status_code == 401

    # 4. Wrong audience -> 401
    wrong_aud_jwt = _sign_rs256_jwt(private_key, valid_header, {**base_claims, "aud": "other-project"})
    assert client.get("/api/status", headers={"Authorization": f"Bearer {wrong_aud_jwt}"}).status_code == 401

    # 5. Wrong issuer -> 401
    wrong_iss_jwt = _sign_rs256_jwt(
        private_key,
        valid_header,
        {**base_claims, "iss": "https://securetoken.google.com/other-project"},
    )
    assert client.get("/api/status", headers={"Authorization": f"Bearer {wrong_iss_jwt}"}).status_code == 401

    # 6. Wrong signature -> 401
    bad_sig_jwt = _sign_rs256_jwt(other_key, valid_header, base_claims)
    assert client.get("/api/status", headers={"Authorization": f"Bearer {bad_sig_jwt}"}).status_code == 401

    # 7. Disallowed alg ("none") -> 401
    none_header = {"alg": "none", "kid": kid, "typ": "JWT"}
    alg_none_jwt = _sign_rs256_jwt(private_key, none_header, base_claims)
    assert client.get("/api/status", headers={"Authorization": f"Bearer {alg_none_jwt}"}).status_code == 401

    auth_manager.firebase_verifier.clear_cache()


def test_camera_agent_sends_bearer_token(tmp_path: Path) -> None:
    """Verifies astrolink_camera_agent.py attaches Authorization: Bearer header."""
    import astrolink_camera_agent as agent

    sample_file = tmp_path / "frame_01.jpg"
    sample_file.write_bytes(b"\xff\xd8\xff\xe0test-jpeg")

    captured_headers: Dict[str, str] = {}

    def fake_urlopen(req, timeout=10.0):
        captured_headers.update(dict(req.header_items()))
        resp = MagicMock()
        resp.status = 200
        resp.__enter__.return_value = resp
        resp.__exit__.return_value = False
        return resp

    with patch("urllib.request.urlopen", side_effect=fake_urlopen):
        ok = agent.upload_sub_exposure(
            "http://127.0.0.1:8080",
            sample_file,
            pair_code="ABC123",
            api_token="camera-node-secret",
        )
        assert ok is True
        assert captured_headers.get("Authorization") == "Bearer camera-node-secret"

        captured_headers.clear()
        agent.register_pair_code("http://127.0.0.1:8080", "ABC123", api_token="camera-node-secret")
        assert captured_headers.get("Authorization") == "Bearer camera-node-secret"
