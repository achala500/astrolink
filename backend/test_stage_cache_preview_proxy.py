"""Regression tests for stage-keyed linear/stretch caching and 1080p preview proxy."""

from __future__ import annotations

import base64
import io
from typing import Any, Dict, List

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

import backend.app.main as main_mod
from backend.app.main import (
    DEFAULT_RENDER_SETTINGS,
    GRADING_STAGE_KEYS,
    LINEAR_STAGE_KEYS,
    STRETCH_STAGE_KEYS,
    AstrophotographySession,
    app,
    session,
)


def _make_synthetic_stack_rgb(h: int = 1200, w: int = 1600, seed: int = 42) -> np.ndarray:
    """Creates a synthetic RGB float32 frame with stars, including one beyond 1080p bounds."""
    rng = np.random.default_rng(seed)
    img = np.full((h, w, 3), 0.08, dtype=np.float32)
    img += rng.normal(0.0, 0.01, (h, w, 3)).astype(np.float32)

    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    # Place deterministic stars including one near (w - 150, h - 150) for full-res PSF checks
    star_coords = [
        (w * 0.25, h * 0.25, 0.75),
        (w * 0.50, h * 0.50, 0.85),
        (w - 150.0, h - 150.0, 0.90),
    ]
    for x0, y0, flux in star_coords:
        r2 = (xx - x0) ** 2 + (yy - y0) ** 2
        psf = flux * np.exp(-r2 / (2.0 * 1.8 * 1.8))
        for c in range(3):
            img[:, :, c] += psf

    return np.clip(img, 0.0, 1.0).astype(np.float32)


def _make_starry_subexposure(h: int = 240, w: int = 240, seed: int = 17, shift_x: float = 0.0, shift_y: float = 0.0) -> np.ndarray:
    """Creates a clean starfield suitable for process_sub_exposure alignment and quality gates."""
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    img = np.full((h, w, 3), 0.06, dtype=np.float32)
    xs = rng.uniform(25, w - 25, 35) + shift_x
    ys = rng.uniform(25, h - 25, 35) + shift_y
    fluxes = rng.uniform(0.35, 0.9, 35)
    for x0, y0, flux in zip(xs, ys, fluxes):
        psf = flux * np.exp(-((xx - x0) ** 2 + (yy - y0) ** 2) / (2.0 * 1.7 * 1.7))
        for c in range(3):
            img[:, :, c] += psf
    img += np.random.default_rng(seed + int(abs(shift_x * 11))).normal(0.0, 0.012, img.shape).astype(np.float32)
    return np.clip(img, 0.0, 1.0).astype(np.float32)


def _install_stage_spies(monkeypatch: pytest.MonkeyPatch, sess: AstrophotographySession) -> Dict[str, List[Any]]:
    """Wraps all linear stage functions and _apply_stretch to count invocations and inspect input shapes."""
    calls: Dict[str, List[Any]] = {
        "gradient": [],
        "chromatic": [],
        "scnr": [],
        "denoise": [],
        "deconv": [],
        "star_red": [],
        "wavelet": [],
        "stretch": [],
    }

    orig_gradient = main_mod.remove_background_gradient
    orig_chromatic = main_mod.align_chromatic_channels
    orig_scnr = main_mod.apply_scnr_color_balance
    orig_denoise = main_mod.neural_engine.denoise
    orig_deconv = main_mod.deconvolve_stars_rl
    orig_star_red = main_mod.apply_star_reduction
    orig_wavelet = main_mod.apply_wavelet_clarity
    orig_stretch = sess._apply_stretch

    def wrap_gradient(img, *args, **kwargs):
        calls["gradient"].append(img.shape)
        return orig_gradient(img, *args, **kwargs)

    def wrap_chromatic(img, *args, **kwargs):
        calls["chromatic"].append(img.shape)
        return orig_chromatic(img, *args, **kwargs)

    def wrap_scnr(img, *args, **kwargs):
        calls["scnr"].append(img.shape)
        return orig_scnr(img, *args, **kwargs)

    def wrap_denoise(img, *args, **kwargs):
        calls["denoise"].append(img.shape)
        return orig_denoise(img, *args, **kwargs)

    def wrap_deconv(img, *args, **kwargs):
        calls["deconv"].append(img.shape)
        return orig_deconv(img, *args, **kwargs)

    def wrap_star_red(img, *args, **kwargs):
        calls["star_red"].append(img.shape)
        return orig_star_red(img, *args, **kwargs)

    def wrap_wavelet(img, *args, **kwargs):
        calls["wavelet"].append(img.shape)
        return orig_wavelet(img, *args, **kwargs)

    def wrap_stretch(linear_img, *args, **kwargs):
        calls["stretch"].append(linear_img.shape)
        return orig_stretch(linear_img, *args, **kwargs)

    monkeypatch.setattr(main_mod, "remove_background_gradient", wrap_gradient)
    monkeypatch.setattr(main_mod, "align_chromatic_channels", wrap_chromatic)
    monkeypatch.setattr(main_mod, "apply_scnr_color_balance", wrap_scnr)
    monkeypatch.setattr(main_mod.neural_engine, "denoise", wrap_denoise)
    monkeypatch.setattr(main_mod, "deconvolve_stars_rl", wrap_deconv)
    monkeypatch.setattr(main_mod, "apply_star_reduction", wrap_star_red)
    monkeypatch.setattr(main_mod, "apply_wavelet_clarity", wrap_wavelet)
    monkeypatch.setattr(sess, "_apply_stretch", wrap_stretch)
    return calls


def _total_linear_calls(calls: Dict[str, List[Any]]) -> int:
    return sum(
        len(calls[k])
        for k in ("gradient", "chromatic", "scnr", "denoise", "deconv", "star_red", "wavelet")
    )


def test_default_render_settings_exact_stage_partition() -> None:
    """LINEAR_STAGE_KEYS, STRETCH_STAGE_KEYS, and GRADING_STAGE_KEYS form an exact partition."""
    lin = set(LINEAR_STAGE_KEYS)
    str_ = set(STRETCH_STAGE_KEYS)
    grd = set(GRADING_STAGE_KEYS)

    assert lin.isdisjoint(str_)
    assert lin.isdisjoint(grd)
    assert str_.isdisjoint(grd)
    assert (lin | str_ | grd) == set(DEFAULT_RENDER_SETTINGS.keys())


def test_grading_only_updates_reuse_linear_and_stretch_caches(monkeypatch: pytest.MonkeyPatch) -> None:
    """Grading-only slider updates skip all linear stages and _apply_stretch without mutating cached arrays."""
    sess = AstrophotographySession()
    frame = _make_synthetic_stack_rgb(h=1200, w=1600, seed=1)
    sess.stacker.add_frame(frame)

    calls = _install_stage_spies(monkeypatch, sess)

    # Initial render populates both caches
    sess.render_master_preview()
    assert _total_linear_calls(calls) > 0
    assert len(calls["stretch"]) == 1
    assert sess.last_processed_linear is not None
    assert sess.last_processed_linear.shape == (1200, 1600, 3)

    # Verify 1080p proxy bounds and memory ceiling
    assert sess._preview_linear_proxy is not None
    assert sess._preview_stretched_u8 is not None
    ph, pw = sess._preview_linear_proxy.shape[:2]
    assert ph <= 1080 and pw <= 1920
    assert sess._preview_linear_proxy.dtype == np.float32
    assert sess._preview_stretched_u8.dtype == np.uint8
    assert calls["stretch"][0][:2] == (ph, pw)

    # Snapshot cached buffers to verify zero in-place mutation
    proxy_snapshot = sess._preview_linear_proxy.copy()
    stretched_snapshot = sess._preview_stretched_u8.copy()
    proxy_id = id(sess._preview_linear_proxy)
    stretched_id = id(sess._preview_stretched_u8)

    for v in calls.values():
        v.clear()

    # Adjust only grading keys
    for patch in (
        {"exposure": 0.45},
        {"contrast": 0.25},
        {"vibrance": 0.40},
        {"toneCurve": [[0.0, 0.0], [0.5, 0.68], [1.0, 1.0]]},
        {"cropRect": [0.1, 0.1, 0.8, 0.8]},
    ):
        res = sess.update_render_settings(patch)
        assert res["preview"].startswith("data:image/webp;base64,")

    assert _total_linear_calls(calls) == 0, f"Expected 0 linear calls on grading updates, got {calls}"
    assert len(calls["stretch"]) == 0, f"Expected 0 stretch calls on grading updates, got {calls['stretch']}"
    assert id(sess._preview_linear_proxy) == proxy_id
    assert id(sess._preview_stretched_u8) == stretched_id
    assert np.array_equal(sess._preview_linear_proxy, proxy_snapshot)
    assert np.array_equal(sess._preview_stretched_u8, stretched_snapshot)


def test_stretch_only_updates_skip_linear_and_run_on_1080p_proxy(monkeypatch: pytest.MonkeyPatch) -> None:
    """Stretch-only updates skip linear stages and recompute stretch on the 1080p preview proxy."""
    sess = AstrophotographySession()
    frame = _make_synthetic_stack_rgb(h=1350, w=1800, seed=2)
    sess.stacker.add_frame(frame)
    calls = _install_stage_spies(monkeypatch, sess)

    sess.render_master_preview()
    proxy_id = id(sess._preview_linear_proxy)
    proxy_snapshot = sess._preview_linear_proxy.copy()
    for v in calls.values():
        v.clear()

    stretch_updates = [
        {"stretchMode": "mtf"},
        {"targetBg": 0.30},
        {"stretchMode": "asinh", "asinhBeta": 110.0},
        {"stretchMode": "ghs", "ghsD": 4.2},
        {"blackPoint": 0.05},
    ]
    for idx, patch in enumerate(stretch_updates, start=1):
        sess.update_render_settings(patch)
        assert _total_linear_calls(calls) == 0
        assert len(calls["stretch"]) == idx
        sh, sw = calls["stretch"][-1][:2]
        assert sh <= 1080 and sw <= 1920

    assert id(sess._preview_linear_proxy) == proxy_id
    assert np.array_equal(sess._preview_linear_proxy, proxy_snapshot)


def test_every_linear_key_invalidates_and_recomputes_linear_master(monkeypatch: pytest.MonkeyPatch) -> None:
    """Changing any linear-stage key invalidates and recomputes both last_processed_linear and 1080p proxy."""
    sess = AstrophotographySession()
    frame = _make_synthetic_stack_rgb(h=256, w=256, seed=3)
    sess.stacker.add_frame(frame)
    sess.stacker.add_frame(frame)  # stack_count=2 so chromaticAlign is eligible
    calls = _install_stage_spies(monkeypatch, sess)

    sess.render_master_preview()
    linear_patches = [
        {"clearCityGlow": False},
        {"clearCityGlow": True, "gradientOrder": 3},
        {"chromaticAlign": True},
        {"scnrGreen": False},
        {"scnrGreen": True, "scnrAmount": 0.4},
        {"neuralDenoise": False},
        {"neuralDenoise": True, "denoiseStrength": 0.35},
        {"deconvolveStars": True},
        {"deconvIterations": 2},
        {"starReduction": 0.2},
        {"waveletSharpen": 0.15},
        {"localClarity": 0.2},
    ]

    for patch in linear_patches:
        prev_linear_key = sess._linear_cache_key
        prev_proxy_id = id(sess._preview_linear_proxy)
        for v in calls.values():
            v.clear()

        sess.update_render_settings(patch)
        assert sess._linear_cache_key != prev_linear_key, f"Linear key did not change for {patch}"
        assert id(sess._preview_linear_proxy) != prev_proxy_id, f"Proxy was not refreshed for {patch}"
        assert len(calls["stretch"]) == 1, f"Stretch should recompute after linear invalidation for {patch}"
        if patch.get("clearCityGlow") is not False:
            assert _total_linear_calls(calls) > 0, f"Expected linear stages to run for {patch}"


def test_new_subframe_and_reset_invalidate_stage_caches(monkeypatch: pytest.MonkeyPatch) -> None:
    """process_sub_exposure and reset increment stack generation and invalidate all stage caches."""
    sess = AstrophotographySession()
    calls = _install_stage_spies(monkeypatch, sess)

    f1 = _make_starry_subexposure(h=240, w=240, seed=55, shift_x=0.0, shift_y=0.0)
    f2 = _make_starry_subexposure(h=240, w=240, seed=55, shift_x=3.0, shift_y=-2.0)

    gen0 = sess._stack_generation
    res1 = sess.process_sub_exposure(f1, filename="sub_1.png")
    assert res1["accepted"] is True
    assert sess._stack_generation == gen0 + 1
    key1 = sess._linear_cache_key
    assert key1 is not None

    # Adding second subframe invalidates caches and updates chromaticAlign eligibility (1 -> 2)
    for v in calls.values():
        v.clear()
    res2 = sess.process_sub_exposure(f2, filename="sub_2.png")
    assert res2["accepted"] is True
    assert sess._stack_generation == gen0 + 2
    assert sess._linear_cache_key != key1
    assert _total_linear_calls(calls) > 0
    assert len(calls["stretch"]) == 1

    # Reset clears all cached buffers and keys and increments stack generation
    gen_before_reset = sess._stack_generation
    sess.reset()
    assert sess._stack_generation == gen_before_reset + 1
    assert sess.last_processed_linear is None
    assert sess._linear_cache_key is None
    assert sess._preview_linear_proxy is None
    assert sess._stretch_cache_key is None
    assert sess._preview_stretched_u8 is None


def test_full_resolution_exports_and_star_inspector_bypass_1080p_proxy() -> None:
    """Exports (TIFF, FITS, PNG, JPEG) and star PSF inspection use full-res last_processed_linear."""
    import tifffile
    from astropy.io import fits

    full_h, full_w = 1500, 2000
    full_frame = _make_synthetic_stack_rgb(h=full_h, w=full_w, seed=9)

    with TestClient(app) as client:
        session.reset()
        session.render_settings = dict(DEFAULT_RENDER_SETTINGS)
        session.stacker.add_frame(full_frame)
        session._stack_generation += 1
        session.render_master_preview()

        # Verify preview WebP is bounded within 1920x1080
        assert session.last_preview_webp_bytes is not None
        preview_bgr = cv2.imdecode(np.frombuffer(session.last_preview_webp_bytes, np.uint8), cv2.IMREAD_COLOR)
        assert preview_bgr is not None
        assert preview_bgr.shape[0] <= 1080 and preview_bgr.shape[1] <= 1920

        # 1. Full-res TIFF (processed=true)
        resp_tiff = client.get("/api/export", params={"format": "tiff", "processed": True})
        assert resp_tiff.status_code == 200
        tiff_img = tifffile.imread(io.BytesIO(resp_tiff.content))
        assert tiff_img.shape == (full_h, full_w, 3)

        # 2. Full-res FITS (processed=true)
        resp_fits = client.get("/api/export", params={"format": "fits", "processed": True})
        assert resp_fits.status_code == 200
        with fits.open(io.BytesIO(resp_fits.content)) as hdul:
            assert hdul[0].data.shape == (3, full_h, full_w)

        # 3. Full-res PNG & JPEG without crop/rotation (processed=true)
        resp_png = client.get("/api/export", params={"format": "png", "processed": True})
        assert resp_png.status_code == 200
        png_img = cv2.imdecode(np.frombuffer(resp_png.content, np.uint8), cv2.IMREAD_COLOR)
        assert png_img.shape[:2] == (full_h, full_w)

        resp_jpg = client.get("/api/export", params={"format": "jpeg", "processed": True})
        assert resp_jpg.status_code == 200
        jpg_img = cv2.imdecode(np.frombuffer(resp_jpg.content, np.uint8), cv2.IMREAD_COLOR)
        assert jpg_img.shape[:2] == (full_h, full_w)

        # 4. Full-res PNG with rotation (90 deg) + cropRect (50% x 50%)
        reproc = client.post("/api/reprocess", json={"rotateQuarter": 1, "cropRect": [0.25, 0.25, 0.5, 0.5]})
        assert reproc.status_code == 200
        resp_png_cropped = client.get("/api/export", params={"format": "png", "processed": True})
        assert resp_png_cropped.status_code == 200
        cropped_img = cv2.imdecode(np.frombuffer(resp_png_cropped.content, np.uint8), cv2.IMREAD_COLOR)
        # After 90-deg rotation: (2000, 1500), then 50% crop: (1000, 750)
        assert cropped_img.shape[:2] == (full_w // 2, full_h // 2)

        # 5. Star PSF inspection at full-resolution coordinate beyond 1080p proxy bounds (x=1850, y=1350)
        inspect_resp = client.get("/api/inspect/star", params={"x": full_w - 150, "y": full_h - 150})
        assert inspect_resp.status_code == 200
        psf = inspect_resp.json()
        assert abs(psf["x"] - (full_w - 150)) <= 2.5
        assert abs(psf["y"] - (full_h - 150)) <= 2.5
        assert psf["localSnr"] > 5.0

        # Cleanup
        session.reset()
        session.render_settings = dict(DEFAULT_RENDER_SETTINGS)
