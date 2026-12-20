"""Comprehensive tests for disk auto-save checkpoints, path security, and persistent calibration library.

Covers:
1. Path traversal prevention (`..`, null bytes, absolute path overrides) in storage helpers.
2. Atomic `WelfordStacker.save_checkpoint` / `load_checkpoint` round-trip and <200MB RAM ceiling.
3. 10-frame auto-save run writing accepted raw subframes, target-named 32-bit FITS master, and checkpoint.
4. Simulated backend restart + `POST /api/checkpoints/resume` restoring `stackCount`, `totalExp`,
   `subframe_ledger`, and Welford buffers so frame 11 stacks seamlessly onto the restored master.
5. FastAPI lifespan shutdown automatic checkpoint save.
6. Persistent `CalibrationBank` 32-bit FITS masters reloading on restart, plus structured mismatch
   warnings on `add_frame` and `calibrate_light` surfaced in session telemetry.
7. Auto-save & checkpoint REST endpoints (`/api/autosave/status`, `/api/autosave/settings`,
   `/api/checkpoints/latest`, `/api/checkpoints/resume`).
"""

from __future__ import annotations

import io
import sys
from pathlib import Path
from typing import Tuple

import cv2
import numpy as np
import pytest
from astropy.io import fits
from fastapi.testclient import TestClient

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from backend.app.licensing import license_manager, mint_license
from backend.app.main import AstrophotographySession, app, session
from backend.app.pipeline.calibration import CalibrationBank
from backend.app.pipeline.stacker import WelfordStacker
from backend.app.storage import (
    safe_resolve,
    sanitize_filename,
    sanitize_target_name,
)


def _make_star_jpeg(
    width: int = 256,
    height: int = 256,
    num_stars: int = 45,
    seed: int = 42,
    shift: Tuple[float, float] = (0.0, 0.0),
) -> bytes:
    """Generates a deterministic synthetic star-field JPEG for stacking tests."""
    rng = np.random.default_rng(seed)
    field = np.zeros((height, width), dtype=np.float32)

    # Fixed star pattern based on base seed 42 so all frames align cleanly
    star_rng = np.random.default_rng(42)
    x_coords = star_rng.uniform(35, width - 35, num_stars)
    y_coords = star_rng.uniform(35, height - 35, num_stars)
    intensities = star_rng.uniform(0.55, 1.0, num_stars)
    sigmas = star_rng.uniform(1.4, 2.0, num_stars)

    y_grid, x_grid = np.mgrid[0:height, 0:width]
    for x0, y0, intensity, sigma in zip(x_coords, y_coords, intensities, sigmas):
        r2 = (x_grid - x0) ** 2 + (y_grid - y0) ** 2
        field += (intensity * np.exp(-r2 / (2.0 * sigma**2))).astype(np.float32)

    dx, dy = shift
    if abs(dx) > 1e-4 or abs(dy) > 1e-4:
        mat = np.float32([[1, 0, dx], [0, 1, dy]])
        field = cv2.warpAffine(field, mat, (width, height), borderMode=cv2.BORDER_CONSTANT, borderValue=0)

    noise = rng.normal(0.0, 0.004, (height, width)).astype(np.float32)
    img = np.clip(field + 0.05 + noise, 0.0, 1.0)
    u8 = (img * 255.0).astype(np.uint8)
    ok, encoded = cv2.imencode(".jpg", u8, [cv2.IMWRITE_JPEG_QUALITY, 95])
    assert ok
    return encoded.tobytes()


# =====================================================================
# 1. PATH SANITIZATION & TRAVERSAL GUARDRAILS
# =====================================================================


def test_storage_path_sanitization_blocks_traversal(tmp_path: Path) -> None:
    """Rejects '..', null bytes, and absolute path overrides while sanitizing target/file names."""
    root = tmp_path / "storage"
    root.mkdir()

    # safe_resolve must reject traversal, null bytes, and absolute overrides
    for bad in ("../escape", "sub/../../escape", "/etc/passwd", "\\Windows\\System32", "C:\\evil", "a\x00b"):
        with pytest.raises(ValueError):
            safe_resolve(root, bad)

    # Valid nested relative path resolves inside root
    good = safe_resolve(root, "sessions", "M42_Orion", "checkpoint.npz")
    assert good.is_relative_to(root.resolve())

    # Target name sanitization neutralizes traversal & special chars
    assert sanitize_target_name("M42 / Orion Nebula") == "M42_Orion_Nebula"
    assert sanitize_target_name("../../etc/passwd") == "etc_passwd"
    assert sanitize_target_name("   ") == "unnamed_target"
    with pytest.raises(ValueError):
        sanitize_target_name("M31\x00evil")

    # Filename sanitization strips directories and keeps extension
    assert sanitize_filename("../../secret/frame 01.FITS") == "frame_01.fits"
    assert sanitize_filename("C:\\Users\\obs\\light_001.cr2") == "light_001.cr2"
    with pytest.raises(ValueError):
        sanitize_filename("frame\x00.jpg")


# =====================================================================
# 2. WELFORD STACKER ATOMIC CHECKPOINTS & MEMORY CEILING
# =====================================================================


def test_welford_stacker_checkpoint_roundtrip_and_memory(tmp_path: Path) -> None:
    """Verifies atomic save/load of Welford buffers and <200MB RAM across 100 frames with checkpoints."""
    stacker = WelfordStacker(sigma_clip=2.5, min_samples_for_clip=3)
    rng = np.random.default_rng(7)
    cp_path = tmp_path / "welford_checkpoint.npz"

    for idx in range(100):
        frame = np.full((180, 180, 3), 0.25, dtype=np.float32) + rng.normal(
            0.0, 0.006, (180, 180, 3)
        ).astype(np.float32)
        stacker.add_frame(frame, weight=1.0 + (idx % 3) * 0.1)
        if (idx + 1) % 20 == 0:
            stacker.save_checkpoint(cp_path)
            assert stacker.get_memory_usage_mb() < 200.0

    assert cp_path.is_file()
    # Ensure no leftover temporary files remain
    leftovers = [p for p in tmp_path.iterdir() if p.suffix == ".tmp"]
    assert leftovers == []

    restored = WelfordStacker()
    loaded_count = restored.load_checkpoint(cp_path)
    assert loaded_count == 100
    assert restored.total_frames_processed == 100
    assert np.allclose(restored.mean, stacker.mean, atol=1e-6)
    assert np.allclose(restored.m2, stacker.m2, atol=1e-6)
    assert np.array_equal(restored.counts, stacker.counts)
    assert np.allclose(restored.weight_sum, stacker.weight_sum, atol=1e-6)

    # Verify frame 101 stacks seamlessly onto restored Welford buffers
    frame_101 = np.full((180, 180, 3), 0.25, dtype=np.float32)
    assert restored.add_frame(frame_101, weight=1.0) == 101
    assert restored.get_memory_usage_mb() < 200.0


# =====================================================================
# 3. 10-FRAME AUTO-SAVE, RESTART, RESUME, AND FRAME 11 CONTINUATION
# =====================================================================


def test_ten_frame_autosave_restart_resume_and_frame_11(tmp_path: Path) -> None:
    """Stacks 10 frames with auto-save, simulates restart, resumes via API, and stacks frame 11."""
    prev_root = session.storage_root
    prev_enabled = session.autosave_enabled
    prev_interval = session.checkpoint_interval

    # Activate an unlimited offline license so frame 11 is not blocked by trial cap
    valid_key = mint_license("Test Observer", "lifetime")
    license_manager.activate_license(valid_key, persist=False)

    try:
        storage_root = tmp_path / "field_storage"
        session.reset()
        session.configure_storage_root(storage_root, reload_calibration=False)
        session.update_autosave_settings(enabled=True, checkpoint_interval=5)
        session.set_metadata({"objectName": "M42 Orion Nebula"})

        with TestClient(app) as client:
            for idx in range(10):
                jpg = _make_star_jpeg(seed=100 + idx, shift=(idx * 0.2, -idx * 0.15))
                resp = client.post(
                    "/api/upload?exposure_seconds=30.0",
                    files={"file": (f"m42_sub_{idx + 1:02d}.jpg", jpg, "image/jpeg")},
                )
                assert resp.status_code == 200, resp.text
                body = resp.json()
                assert body["telemetry"]["stackCount"] == idx + 1

            # Verify raw subframes, target-named 32-bit FITS master, and atomic checkpoint on disk
            latest_resp = client.get("/api/checkpoints/latest")
            assert latest_resp.status_code == 200
            latest_data = latest_resp.json()
            assert latest_data["available"] is True
            cp = latest_data["checkpoint"]
            assert cp["stackCount"] == 10
            assert cp["totalExp"] == pytest.approx(300.0, abs=0.5)
            assert cp["masterFitsName"] == "M42_Orion_Nebula_master_32bit.fits"

            session_dir = safe_resolve(storage_root, cp["sessionDir"])
            subframes_dir = session_dir / "subframes"
            saved_subs = sorted(subframes_dir.glob("*.jpg"))
            assert len(saved_subs) == 10

            fits_path = session_dir / "M42_Orion_Nebula_master_32bit.fits"
            assert fits_path.is_file()
            with fits.open(fits_path) as hdul:
                assert hdul[0].header["STACKCNT"] == 10
                assert hdul[0].header["OBJECT"] == "M42 Orion Nebula"
                assert hdul[0].data.dtype.kind == "f"

            assert (session_dir / "checkpoint.npz").is_file()
            pre_restart_mean = session.stacker.mean.copy()
            pre_restart_ledger_len = len(session.subframe_ledger)

            # Simulate backend restart by resetting in-memory session state
            session.reset()
            assert session.stacker.total_frames_processed == 0
            assert session.total_exp_seconds == 0.0
            assert len(session.subframe_ledger) == 0

            # Resume checkpoint via REST endpoint
            resume_resp = client.post("/api/checkpoints/resume")
            assert resume_resp.status_code == 200, resume_resp.text
            resumed = resume_resp.json()
            assert resumed["status"] == "resumed"
            assert resumed["telemetry"]["stackCount"] == 10
            assert resumed["telemetry"]["totalExp"] == pytest.approx(300.0, abs=0.5)
            assert len(session.subframe_ledger) == pre_restart_ledger_len
            assert np.allclose(session.stacker.mean, pre_restart_mean, atol=1e-6)
            assert resumed["preview"] is not None

            # Stack frame 11 seamlessly onto the restored master
            jpg_11 = _make_star_jpeg(seed=211, shift=(0.5, -0.4))
            resp_11 = client.post(
                "/api/upload?exposure_seconds=30.0",
                files={"file": ("m42_sub_11.jpg", jpg_11, "image/jpeg")},
            )
            assert resp_11.status_code == 200, resp_11.text
            tel_11 = resp_11.json()["telemetry"]
            assert tel_11["stackCount"] == 11
            assert tel_11["totalExp"] == pytest.approx(330.0, abs=0.5)

            # Toggle auto-save via REST endpoint
            toggle_resp = client.post(
                "/api/autosave/settings",
                json={"enabled": False, "checkpointInterval": 10},
            )
            assert toggle_resp.status_code == 200
            assert toggle_resp.json()["autosave"]["enabled"] is False
            assert toggle_resp.json()["autosave"]["checkpointInterval"] == 10
    finally:
        session.reset()
        session.configure_storage_root(prev_root, reload_calibration=False)
        session.update_autosave_settings(enabled=prev_enabled, checkpoint_interval=prev_interval)
        license_manager.deactivate()


def test_lifespan_shutdown_writes_checkpoint(tmp_path: Path) -> None:
    """Verifies FastAPI lifespan shutdown saves a checkpoint even between periodic intervals."""
    prev_root = session.storage_root
    prev_enabled = session.autosave_enabled
    prev_interval = session.checkpoint_interval

    try:
        storage_root = tmp_path / "shutdown_storage"
        session.reset()
        session.configure_storage_root(storage_root, reload_calibration=False)
        session.update_autosave_settings(enabled=True, checkpoint_interval=10)
        session.set_metadata({"objectName": "NGC 7000"})

        with TestClient(app) as client:
            for idx in range(2):
                jpg = _make_star_jpeg(seed=300 + idx)
                resp = client.post(
                    "/api/upload?exposure_seconds=20.0",
                    files={"file": (f"ngc7000_{idx + 1}.jpg", jpg, "image/jpeg")},
                )
                assert resp.status_code == 200
            # Before shutdown (interval=10), no periodic checkpoint has been written yet
            assert not (storage_root / "latest_checkpoint.json").exists()

        # Exiting TestClient triggers lifespan shutdown -> checkpoint must now exist
        assert (storage_root / "latest_checkpoint.json").is_file()
        fresh = AstrophotographySession(storage_root=storage_root)
        info = fresh.get_latest_checkpoint_info()
        assert info is not None
        assert info["stackCount"] == 2
        assert info["targetName"] == "NGC 7000"
    finally:
        session.reset()
        session.configure_storage_root(prev_root, reload_calibration=False)
        session.update_autosave_settings(enabled=prev_enabled, checkpoint_interval=prev_interval)


# =====================================================================
# 4. PERSISTENT CALIBRATION LIBRARY & MISMATCH WARNINGS
# =====================================================================


def test_calibration_bank_fits_persistence_reload_and_mismatch_warnings(tmp_path: Path) -> None:
    """Persists Dark/Flat/Bias masters to 32-bit FITS, reloads after restart, and emits mismatch warnings."""
    cal_dir = tmp_path / "calibration"
    bank = CalibrationBank(storage_dir=cal_dir)

    dark_a = np.full((128, 128, 3), 0.08, dtype=np.float32)
    dark_b = np.full((128, 128, 3), 0.12, dtype=np.float32)
    flat_a = np.full((128, 128, 3), 0.80, dtype=np.float32)
    bias_a = np.full((128, 128, 3), 0.02, dtype=np.float32)

    res1 = bank.add_frame("dark", dark_a)
    assert res1["accepted"] is True
    assert res1["persisted"]["dark"] is True
    res2 = bank.add_frame("dark", dark_b)
    assert res2["accepted"] is True
    assert res2["darkCount"] == 2
    bank.add_frame("flat", flat_a)
    bank.add_frame("bias", bias_a)

    # Verify 32-bit FITS files and metadata headers on disk
    for ftype, expected_cnt in (("dark", 2), ("flat", 1), ("bias", 1)):
        fits_file = cal_dir / f"master_{ftype}.fits"
        assert fits_file.is_file()
        with fits.open(fits_file) as hdul:
            assert hdul[0].header["CALTYPE"] == ftype
            assert hdul[0].header["CALCNT"] == expected_cnt
            assert hdul[0].header["CALSHAPE"] == "128x128x3"
            assert hdul[0].data.dtype.kind == "f"

    # Uploading mismatched dark must NOT silently reset existing master; must emit structured warning
    wrong_dark = np.full((64, 64, 3), 0.50, dtype=np.float32)
    mismatch_res = bank.add_frame("dark", wrong_dark)
    assert mismatch_res["accepted"] is False
    assert mismatch_res["darkCount"] == 2  # Existing master preserved!
    assert mismatch_res["darkShape"] == [128, 128, 3]
    assert mismatch_res["warning"]["code"] == "calibration_shape_mismatch"
    assert len(mismatch_res["warnings"]) >= 1

    # Simulate backend restart: fresh CalibrationBank pointing at same storage_dir
    reloaded = CalibrationBank(storage_dir=cal_dir)
    status = reloaded.get_status()
    assert status["darkCount"] == 2
    assert status["flatCount"] == 1
    assert status["biasCount"] == 1
    assert status["darkShape"] == [128, 128, 3]
    assert status["persisted"] == {"dark": True, "flat": True, "bias": True}

    # Verify numeric accuracy of reloaded dark master (~0.10)
    light_match = np.full((128, 128, 3), 0.50, dtype=np.float32)
    calibrated = reloaded.calibrate_light(light_match)
    assert abs(float(np.mean(calibrated)) - 0.40) < 0.01
    assert reloaded.get_light_warnings() == []

    # Verify calibrate_light emits structured mismatch warnings when light shape differs
    light_wrong = np.full((96, 96, 3), 0.50, dtype=np.float32)
    out_wrong = reloaded.calibrate_light(light_wrong)
    assert out_wrong.shape == (96, 96, 3)
    light_warnings = reloaded.get_light_warnings()
    assert len(light_warnings) >= 2  # Dark + Flat skipped with explicit warnings
    assert all(w["code"] == "light_calibration_shape_mismatch" for w in light_warnings)


def test_api_calibration_upload_mismatch_surfaces_in_telemetry(tmp_path: Path) -> None:
    """Verifies /api/calibration/upload returns 409 on shape mismatch and surfaces warnings in telemetry."""
    prev_root = session.storage_root
    try:
        session.reset()
        session.configure_storage_root(tmp_path / "cal_api_storage", reload_calibration=False)
        session.calibration.clear("all")

        with TestClient(app) as client:
            dark_256 = _make_star_jpeg(width=256, height=256, seed=1)
            r1 = client.post(
                "/api/calibration/upload?frame_type=dark",
                files={"file": ("dark_256.jpg", dark_256, "image/jpeg")},
            )
            assert r1.status_code == 200
            assert r1.json()["calibration"]["darkCount"] == 1
            assert r1.json()["calibration"]["persisted"]["dark"] is True

            # Upload mismatched 128x128 dark -> 409 Conflict with structured warning
            dark_128 = _make_star_jpeg(width=128, height=128, seed=2)
            r2 = client.post(
                "/api/calibration/upload?frame_type=dark",
                files={"file": ("dark_128.jpg", dark_128, "image/jpeg")},
            )
            assert r2.status_code == 409
            body = r2.json()
            assert body["status"] == "mismatch_rejected"
            assert body["warning"]["code"] == "calibration_shape_mismatch"
            assert body["calibration"]["darkCount"] == 1
            assert len(body["telemetry"]["calibration"]["warnings"]) >= 1

            # Upload mismatched light frame (192x192) -> accepted but emits calibration warning in telemetry
            light_192 = _make_star_jpeg(width=192, height=192, seed=3)
            r3 = client.post(
                "/api/upload?exposure_seconds=15.0",
                files={"file": ("light_192.jpg", light_192, "image/jpeg")},
            )
            assert r3.status_code == 200
            tel = r3.json()["telemetry"]
            assert any(
                w["code"] == "light_calibration_shape_mismatch"
                for w in tel["calibration"]["warnings"]
            )
            assert tel["alertMessage"] is not None
    finally:
        session.calibration.clear("all")
        session.reset()
        session.configure_storage_root(prev_root, reload_calibration=False)
