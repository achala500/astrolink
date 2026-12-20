"""Tests for AstroLink offline cryptographic licensing and frame limits."""

import base64
import json
import numpy as np
import pytest

from backend.app.licensing import (
    LicenseManager,
    UNVERIFIED_FRAME_LIMIT,
    mint_license,
    verify_license_key,
)
from backend.app.main import AstrophotographySession


def test_mint_and_verify_valid_license():
    """Valid Ed25519 license should verify completely offline with unlimited frames."""
    key = mint_license("Hubble Observer", "lifetime")
    assert isinstance(key, str)
    assert len(key) > 50

    status = verify_license_key(key)
    assert status.is_valid is True
    assert status.licensee == "Hubble Observer"
    assert status.tier == "lifetime"
    assert status.max_frames is None  # Unlimited
    assert status.error is None


def test_tampered_license_rejection():
    """Tampering with licensee or tier must fail cryptographic verification."""
    valid_key = mint_license("Carl Sagan", "lifetime")
    payload = json.loads(base64.b64decode(valid_key).decode("utf-8"))

    # Tamper with the licensee name
    payload["licensee"] = "Imposter"
    tampered_bytes = json.dumps(payload).encode("utf-8")
    tampered_key = base64.b64encode(tampered_bytes).decode("ascii")

    status = verify_license_key(tampered_key)
    assert status.is_valid is False
    assert status.max_frames == UNVERIFIED_FRAME_LIMIT
    assert "Cryptographic signature mismatch" in (status.error or "")


def test_malformed_key_handling():
    """Corrupted base64 or invalid JSON must fail gracefully without crashing."""
    status = verify_license_key("not-a-valid-base64-string!@#$")
    assert status.is_valid is False
    assert status.max_frames == UNVERIFIED_FRAME_LIMIT
    assert status.error is not None

    empty_status = verify_license_key("")
    assert empty_status.is_valid is False
    assert empty_status.max_frames == UNVERIFIED_FRAME_LIMIT


def test_license_manager_activation_and_deactivation(tmp_path):
    """LicenseManager should handle activation, in-memory status, and deactivation."""
    key_file = tmp_path / "test_license.key"
    mgr = LicenseManager(key_path=key_file)

    # Initial state: unverified trial
    assert mgr.is_licensed() is False
    assert mgr.get_max_frames() == 10

    # Activate valid key
    valid_key = mint_license("Galileo Galilei", "field_pro")
    status = mgr.activate_license(valid_key, persist=True)
    assert status.is_valid is True
    assert mgr.is_licensed() is True
    assert mgr.get_max_frames() is None
    assert key_file.is_file()

    # Deactivate
    mgr.deactivate()
    assert mgr.is_licensed() is False
    assert mgr.get_max_frames() == 10
    assert not key_file.is_file()


def test_stacking_frame_limit_enforcement():
    """Unverified instances must be capped at 10 frames maximum."""
    sess = AstrophotographySession()
    sess.reset()

    # Create dummy aligned star frame
    h, w = 300, 300
    frame = np.full((h, w, 3), 0.05, dtype=np.float32)
    # Add star
    frame[150, 150] = 0.95

    # Simulate stacker having reached 10 frames
    sess.stacker.total_frames_processed = 10

    # Next frame should be rejected due to trial limit
    res = sess.process_frame(frame, "frame_011.fits", sub_exp_seconds=5.0)
    assert res["accepted"] is False
    assert res["reason"] == "license_limit_reached"
    assert "TRIAL_LIMIT" in res["details"]


def test_upload_trial_limit_broadcasts_websocket_telemetry():
    """POST /api/upload returning 422 on license_limit_reached must broadcast TRIAL_LIMIT over WebSocket."""
    from fastapi.testclient import TestClient
    from backend.app.main import app, license_manager, session

    license_manager.deactivate()
    session.reset()
    session.stacker.total_frames_processed = UNVERIFIED_FRAME_LIMIT

    with TestClient(app) as client:
        with client.websocket_connect("/ws") as ws:
            init_msg = ws.receive_json()
            assert init_msg["type"] == "telemetry"

            resp = client.post(
                "/api/upload",
                files={"file": ("frame_011.jpg", b"dummy", "image/jpeg")},
            )
            assert resp.status_code == 422
            body = resp.json()
            assert body["reason"] == "license_limit_reached"
            assert "TRIAL_LIMIT" in body["details"]

            ws_msg = ws.receive_json()
            assert ws_msg["type"] == "telemetry"
            assert "TRIAL_LIMIT" in (ws_msg.get("alertMessage") or "")
            assert ws_msg["license"]["isUnlimited"] is False

    session.reset()


def test_license_deactivate_broadcasts_websocket_telemetry():
    """POST /api/license/deactivate must broadcast updated trial license telemetry to connected WebSocket clients."""
    from fastapi.testclient import TestClient
    from backend.app.main import app, license_manager, session

    valid_key = mint_license("Broadcast Tester", "lifetime")
    session.reset()

    with TestClient(app) as client:
        try:
            with client.websocket_connect("/ws") as ws:
                init_msg = ws.receive_json()
                assert init_msg["type"] == "telemetry"

                act_resp = client.post("/api/license/activate", json={"key": valid_key})
                assert act_resp.status_code == 200
                act_ws = ws.receive_json()
                assert act_ws["type"] == "telemetry"
                assert act_ws["license"]["isUnlimited"] is True

                deact_resp = client.post("/api/license/deactivate")
                assert deact_resp.status_code == 200
                assert deact_resp.json()["license"]["isUnlimited"] is False

                deact_ws = ws.receive_json()
                assert deact_ws["type"] == "telemetry"
                assert deact_ws["license"]["isUnlimited"] is False
                assert deact_ws["license"]["maxFrames"] == UNVERIFIED_FRAME_LIMIT
        finally:
            license_manager.deactivate()
            session.reset()

