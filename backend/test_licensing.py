"""Tests for AstroLink offline cryptographic licensing and frame limits."""

import base64
import json
import os
import subprocess
import sys

import numpy as np
import pytest
from cryptography.hazmat.primitives.asymmetric import ed25519
from fastapi.testclient import TestClient

from backend.app import licensing
from backend.app import main as main_module
from backend.app.licensing import (
    LicenseManager,
    UNVERIFIED_FRAME_LIMIT,
    mint_license,
    verify_license_key,
)
from backend.app.main import AstrophotographySession, app

OLD_COMPROMISED_PUBLIC_KEY_HEX = (
    "1658de0da16562b43a7afbf9fa6e84589ce1c28b260259640dbb17001a4b7dd0"
)
OLD_REVOKED_EXAMPLE_LICENSE_KEY = (
    "eyJsaWNlbnNlZSI6IkFzdHJvTGluayBGaWVsZCBFeHBsb3JlciIsInRpZXIiOiJsaWZldGltZSIs"
    "InNpZ25hdHVyZSI6Ik9zVUZZSURSdnpvd1hESVlNb3ZhU3FPUG4rWllPQ1M1S0Q2em5Id1FvS0th"
    "T1B1WVJYVXNRTXYzVW1yeU1EeDFudkNmQjRsZzJkbmNmaDBNdUwvUUNBPT0ifQ=="
)


@pytest.fixture
def ephemeral_keypair(monkeypatch):
    """Generates a fresh Ed25519 keypair per test and patches MASTER_PUBLIC_KEY_HEX."""
    private_key = ed25519.Ed25519PrivateKey.generate()
    priv_hex = private_key.private_bytes_raw().hex()
    pub_hex = private_key.public_key().public_bytes_raw().hex()
    monkeypatch.setattr(licensing, "MASTER_PUBLIC_KEY_HEX", pub_hex)
    return priv_hex, pub_hex


def test_mint_and_verify_valid_license(ephemeral_keypair):
    """Valid Ed25519 license should verify completely offline with unlimited frames."""
    priv_hex, _ = ephemeral_keypair
    key = mint_license("Hubble Observer", "lifetime", private_key_hex=priv_hex)
    assert isinstance(key, str)
    assert len(key) > 50

    status = verify_license_key(key)
    assert status.is_valid is True
    assert status.licensee == "Hubble Observer"
    assert status.tier == "lifetime"
    assert status.max_frames is None  # Unlimited
    assert status.error is None


def test_tampered_license_rejection(ephemeral_keypair):
    """Tampering with licensee or tier must fail cryptographic verification."""
    priv_hex, _ = ephemeral_keypair
    valid_key = mint_license("Carl Sagan", "lifetime", private_key_hex=priv_hex)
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


def test_license_manager_activation_and_deactivation(tmp_path, ephemeral_keypair):
    """LicenseManager should handle activation, in-memory status, and deactivation."""
    priv_hex, _ = ephemeral_keypair
    key_file = tmp_path / "test_license.key"
    mgr = LicenseManager(key_path=key_file)

    # Initial state: unverified trial
    assert mgr.is_licensed() is False
    assert mgr.get_max_frames() == 10

    # Activate valid key
    valid_key = mint_license("Galileo Galilei", "field_pro", private_key_hex=priv_hex)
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


def test_no_hardcoded_private_key_and_public_key_rotated():
    """Regression: module must not expose _MASTER_PRIVATE_KEY_HEX and must rotate public key."""
    assert not hasattr(licensing, "_MASTER_PRIVATE_KEY_HEX")
    assert licensing.MASTER_PUBLIC_KEY_HEX != OLD_COMPROMISED_PUBLIC_KEY_HEX
    pub_bytes = bytes.fromhex(licensing.MASTER_PUBLIC_KEY_HEX)
    assert len(pub_bytes) == 32
    ed25519.Ed25519PublicKey.from_public_bytes(pub_bytes)


def test_mint_license_requires_explicit_private_key():
    """Regression: mint_license must refuse to mint without an explicit private key."""
    with pytest.raises((TypeError, ValueError)):
        mint_license("Audit Test User", "lifetime")

    with pytest.raises(ValueError):
        mint_license("Audit Test User", "lifetime", private_key_hex="   ")


def test_cli_mint_requires_explicit_private_key():
    """Regression: CLI mint subcommand must fail when no signing key is supplied."""
    env = os.environ.copy()
    env.pop("ASTROLINK_SIGNING_PRIVATE_KEY_HEX", None)
    proc = subprocess.run(
        [sys.executable, "-m", "backend.app.licensing", "mint", "Audit Test User", "lifetime"],
        capture_output=True,
        text=True,
        env=env,
        check=False,
    )
    assert proc.returncode != 0
    assert "private signing key is required" in proc.stderr.lower()


def test_activate_rejects_old_compromised_and_forged_keys(tmp_path, monkeypatch):
    """Regression: POST /api/license/activate must reject old-keypair and forged licenses."""
    isolated_mgr = LicenseManager(key_path=tmp_path / "license.key")
    monkeypatch.setattr(main_module, "license_manager", isolated_mgr)

    client = TestClient(app)

    # 1. Legacy key signed by the old compromised keypair must be rejected
    resp_old = client.post("/api/license/activate", json={"key": OLD_REVOKED_EXAMPLE_LICENSE_KEY})
    assert resp_old.status_code == 400

    # 2. Key signed by an arbitrary non-master Ed25519 keypair must be rejected
    rogue_priv_hex = ed25519.Ed25519PrivateKey.generate().private_bytes_raw().hex()
    forged_key = mint_license("Audit Test User", "lifetime", private_key_hex=rogue_priv_hex)
    resp_forged = client.post("/api/license/activate", json={"key": forged_key})
    assert resp_forged.status_code == 400

    # 3. Server remains in community_trial with 10-frame limit
    status_resp = client.get("/api/license")
    assert status_resp.status_code == 200
    data = status_resp.json()
    assert data["isValid"] is False
    assert data["tier"] == "community_trial"
    assert data["maxFrames"] == UNVERIFIED_FRAME_LIMIT
    assert data["isUnlimited"] is False
