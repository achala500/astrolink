"""Tests for AstroLink Neural Engine, PSF Deconvolution, Weighted West-Welford,
Cached Astrometric Alignment, Quality Scoring, and Enhanced FastAPI Endpoints.
"""

from __future__ import annotations

import io
import time

import numpy as np
import pytest
from fastapi.testclient import TestClient

from backend.app.main import app, intervalometer, session
from backend.app.pipeline.alignment import align_frame, build_reference_anchor
from backend.app.pipeline.gates import (
    compute_fwhm,
    compute_subframe_quality,
    inspect_star_at,
    measure_field_fwhm,
)
from backend.app.pipeline.neural import (
    AstroNeuralEngine,
    align_chromatic_channels,
    apply_scnr_color_balance,
    deconvolve_stars_rl,
    neural_engine,
)
from backend.app.pipeline.simulator import DeepSkySimulator
from backend.app.pipeline.stacker import WelfordStacker


def _make_star_field_rgb(
    h: int = 256,
    w: int = 256,
    sigma_psf: float = 1.8,
    noise_std: float = 0.025,
    seed: int = 42,
) -> np.ndarray:
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    img = np.full((h, w, 3), 0.06, dtype=np.float32)

    xs = rng.uniform(25, w - 25, 35)
    ys = rng.uniform(25, h - 25, 35)
    fluxes = rng.uniform(0.35, 0.90, 35)

    for x0, y0, flux in zip(xs, ys, fluxes):
        psf = flux * np.exp(-((xx - x0) ** 2 + (yy - y0) ** 2) / (2.0 * sigma_psf * sigma_psf))
        img[:, :, 0] += psf * 0.95
        img[:, :, 1] += psf * 0.98
        img[:, :, 2] += psf * 1.00

    # Place a deterministic reference star right at (128, 128)
    cen_psf = 0.80 * np.exp(-((xx - 128.0) ** 2 + (yy - 128.0) ** 2) / (2.0 * sigma_psf * sigma_psf))
    for c in range(3):
        img[:, :, c] += cen_psf

    if noise_std > 0:
        img += rng.normal(0.0, noise_std, img.shape).astype(np.float32)

    return np.clip(img, 0.0, 1.0).astype(np.float32)


def test_onnx_neural_engine_denoises_without_star_loss() -> None:
    """AstroNeuralEngine initializes ONNX Runtime, reduces background noise, and preserves star peaks."""
    engine = AstroNeuralEngine()
    assert engine.is_accelerated is True
    assert "ONNX" in engine.provider_name or "CoreML" in engine.provider_name

    noisy = _make_star_field_rgb(h=256, w=256, sigma_psf=1.6, noise_std=0.03, seed=7)
    denoised = engine.denoise(noisy, strength=0.75)

    assert denoised.shape == noisy.shape
    assert denoised.dtype == np.float32
    assert float(denoised.min()) >= 0.0 and float(denoised.max()) <= 1.0

    # Measure background std in a corner patch away from center star
    bg_before = float(np.std(noisy[4:22, 4:22]))
    bg_after = float(np.std(denoised[4:22, 4:22]))
    assert bg_after < bg_before * 0.85, f"Expected background std reduction, got {bg_after:.5f} vs {bg_before:.5f}"

    # Peak brightness of reference star at (128, 128) should remain well preserved (>75%)
    star_before = float(np.max(noisy[123:134, 123:134]))
    star_after = float(np.max(denoised[123:134, 123:134]))
    assert star_after >= star_before * 0.75, f"Star peak dropped unexpectedly: {star_after:.3f} vs {star_before:.3f}"


def test_deconvolve_stars_tightens_psf_without_amplifying_bg() -> None:
    """SNR-damped Richardson-Lucy deconvolution tightens star FWHM while protecting sky background."""
    img = _make_star_field_rgb(h=256, w=256, sigma_psf=2.3, noise_std=0.008, seed=11)
    gray_before = 0.2126 * img[:, :, 0] + 0.7152 * img[:, :, 1] + 0.0722 * img[:, :, 2]
    fwhm_before = compute_fwhm(gray_before[115:142, 115:142])

    deconv = deconvolve_stars_rl(img, iterations=6)
    gray_after = 0.2126 * deconv[:, :, 0] + 0.7152 * deconv[:, :, 1] + 0.0722 * deconv[:, :, 2]
    fwhm_after = compute_fwhm(gray_after[115:142, 115:142])

    assert fwhm_after < fwhm_before, f"Expected tighter FWHM after RL deconvolution ({fwhm_after:.3f} vs {fwhm_before:.3f})"

    # Verify background noise wasn't exploded by deconvolution
    bg_std_before = float(np.std(gray_before[4:22, 4:22]))
    bg_std_after = float(np.std(gray_after[4:22, 4:22]))
    assert bg_std_after <= bg_std_before * 1.25


def test_scnr_and_chromatic_alignment() -> None:
    """SCNR removes green sky cast and chromatic alignment preserves shape & bounds."""
    img = _make_star_field_rgb(h=160, w=160, sigma_psf=1.6, noise_std=0.01)
    img[:, :, 1] = np.clip(img[:, :, 1] + 0.08, 0.0, 1.0)
    scnr = apply_scnr_color_balance(img, amount=0.8)
    assert float(np.median(scnr[:, :, 1])) < float(np.median(img[:, :, 1]))

    aligned = align_chromatic_channels(scnr)
    assert aligned.shape == img.shape
    assert aligned.dtype == np.float32


def test_field_fwhm_star_inspector_and_quality_score() -> None:
    """Multi-star field FWHM, radial star inspector, and photometric quality scoring produce accurate outputs."""
    img = _make_star_field_rgb(h=300, w=300, sigma_psf=1.7, noise_std=0.015, seed=99)
    gray = (0.2126 * img[:, :, 0] + 0.7152 * img[:, :, 1] + 0.0722 * img[:, :, 2]).astype(np.float32)

    med_fwhm, details = measure_field_fwhm(gray)
    # 2.35482 * 1.7 ≈ 4.00px (vs broken whole-frame crop which gave >70px!)
    assert 2.2 <= med_fwhm <= 6.0, f"Field FWHM out of physical range: {med_fwhm}"
    assert details["star_count"] >= 5
    assert len(details["zone_grid_3x3"]) == 3 and len(details["zone_grid_3x3"][0]) == 3

    star_info = inspect_star_at(img, x=151, y=149)
    # Should snap to center star at (128, 128) if nearby or nearest peak; test exact click near (128, 128)
    cen_info = inspect_star_at(img, x=129, y=127)
    assert abs(cen_info["x"] - 128.0) <= 2.0
    assert abs(cen_info["y"] - 128.0) <= 2.0
    assert 2.0 <= cen_info["fwhm"] <= 6.5
    assert len(cen_info["radialProfile"]) == 16
    assert len(cen_info["gaussianFit"]) == 16
    assert cen_info["localSnr"] > 5.0
    assert star_info["localSnr"] >= 0.0

    q = compute_subframe_quality(gray, med_fwhm, eccentricity=0.12, star_count=30, ref_star_count=32)
    assert 0.15 <= q["weight"] <= 2.5
    assert 0.0 <= q["quality_score"] <= 100.0


def test_cached_reference_anchor_and_footprint_alignment() -> None:
    """ReferenceAnchor caches descriptors and aligns drifting subframes with footprint border masking."""
    sim = DeepSkySimulator(target="orion", width=360, height=360)
    ref_rgb, _, _ = sim.render_frame_array(0, inject_satellite=False)
    sub_rgb, _, _ = sim.render_frame_array(3, inject_satellite=False)

    anchor = build_reference_anchor(ref_rgb)
    assert anchor.n_stars > 10
    assert len(anchor.centroids) >= 6

    warped, H, footprint = align_frame(anchor, sub_rgb, return_homography=True, return_footprint=True)
    assert warped.shape == ref_rgb.shape
    assert H.shape == (3, 3)
    assert footprint.dtype == bool
    assert footprint.shape == ref_rgb.shape[:2]
    # Because frame 3 has mount drift, edge footprint should mask some out-of-bounds pixels
    assert np.sum(~footprint) > 0


def test_weighted_west_welford_coherent_rgb_clipping() -> None:
    """Weighted WelfordStacker uses West recurrence, clips coherent RGB outliers, and respects footprint."""
    stacker = WelfordStacker(sigma_clip=2.5, min_samples_for_clip=3)
    rng = np.random.default_rng(123)

    for idx in range(5):
        frame = np.full((80, 80, 3), 0.2, dtype=np.float32) + rng.normal(0.0, 0.004, (80, 80, 3)).astype(np.float32)
        footprint = np.ones((80, 80), dtype=bool)
        if idx == 4:
            # Cosmic ray hit on Red channel only at (40, 40) -> coherent RGB clipping must exclude all 3 channels
            frame[40, 40, 0] = 0.99
            footprint[:5, :] = False  # Masked border should NOT dilute top rows to zero
        stacker.add_frame(frame, weight=1.5 if idx < 2 else 0.8, footprint=footprint)

    assert stacker.get_memory_usage_mb() < 200.0
    assert stacker.last_clipped_pixels >= 1
    res = stacker.get_result()
    assert abs(float(res[40, 40, 0]) - 0.2) < 0.05
    # Border row where footprint was False on frame 4 should keep mean ~0.2, not drop by 20%
    assert abs(float(np.mean(res[:5, :, :])) - 0.2) < 0.03


def test_enhanced_api_endpoints_and_exports() -> None:
    """Validates /api/reprocess, /api/preview/reference, /api/inspect/star, /api/export?format=fits, and /api/simulate/burst."""
    with TestClient(app) as client:
        session.reset()
        sim = DeepSkySimulator(target="andromeda", width=320, height=320)

        for idx in range(3):
            raw_bytes, fname, _, _ = sim.render_frame_bytes(idx, ext=".png", inject_satellite=False)
            r = client.post("/api/upload", files={"file": (fname, raw_bytes, "image/png")})
            assert r.status_code == 200, r.text

        # 1. Reprocess non-destructively with deconvolution enabled
        reproc = client.post("/api/reprocess", json={
            "neuralDenoise": True,
            "denoiseStrength": 0.65,
            "deconvolveStars": True,
            "deconvIterations": 3,
            "stretchMode": "mtf",
            "targetBg": 0.25,
        })
        assert reproc.status_code == 200, reproc.text
        data = reproc.json()
        assert data["preview"].startswith("data:image/webp;base64,")
        assert len(data["telemetry"]["histogram"]["r"]) == 64
        assert data["telemetry"]["neuralProvider"] == neural_engine.provider_name

        # 2. Single-sub Reference Preview
        ref_resp = client.get("/api/preview/reference")
        assert ref_resp.status_code == 200
        assert ref_resp.headers["content-type"] == "image/webp"
        assert len(ref_resp.content) > 200

        # 3. Star PSF Inspector
        inspect_resp = client.get("/api/inspect/star", params={"x": 160, "y": 160})
        assert inspect_resp.status_code == 200
        star_data = inspect_resp.json()
        assert "fwhm" in star_data and "radialProfile" in star_data

        # 4. Scientific 32-bit FITS Export
        fits_resp = client.get("/api/export", params={"format": "fits"})
        assert fits_resp.status_code == 200
        from astropy.io import fits
        with io.BytesIO(fits_resp.content) as buf:
            with fits.open(buf) as hdul:
                assert hdul[0].header["STACKCNT"] == 3
                assert hdul[0].data.shape == (3, 320, 320)

        # 5. Processed PNG Export
        png_resp = client.get("/api/export", params={"format": "png", "processed": True})
        assert png_resp.status_code == 200
        assert png_resp.headers["content-type"] == "image/png"

        # 6. Background Deep-Sky Simulation Burst
        sim_resp = client.post("/api/simulate/burst", json={"target": "cygnus", "frame_count": 2, "reset_first": True})
        assert sim_resp.status_code == 200
        deadline = time.time() + 10.0
        while (intervalometer.is_running or session.stacker.total_frames_processed < 2) and time.time() < deadline:
            time.sleep(0.1)
        intervalometer.stop_sequence()
        assert session.stacker.total_frames_processed >= 1
