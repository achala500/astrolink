"""Unit and integration tests for the 256-bin pre-stretch linear histogram,
linked/unlinked RGB MTF stretching, and manual 3-handle stretch controls.
"""

from __future__ import annotations

import numpy as np
from fastapi.testclient import TestClient

from backend.app.main import (
    DEFAULT_RENDER_SETTINGS,
    AstrophotographySession,
    _compute_rgb_histogram,
    app,
    session,
)
from backend.app.pipeline.stretch import (
    auto_stretch,
    compute_auto_histogram_levels,
    manual_histogram_stretch,
)


def _make_linear_nebula_frame(height: int = 128, width: int = 128) -> np.ndarray:
    """Creates a synthetic linear float32 RGB astronomical frame with faint nebula and stars."""
    rng = np.random.default_rng(123)
    y, x = np.mgrid[0:height, 0:width].astype(np.float32)
    cy, cx = height / 2.0, width / 2.0
    r2 = (x - cx) ** 2 + (y - cy) ** 2

    nebula = 0.08 * np.exp(-r2 / (2.0 * 24.0**2))
    bg = np.zeros((height, width, 3), dtype=np.float32)
    # Deliberate slight warm cast in linear space
    bg[:, :, 0] = 0.04 + nebula * 1.4
    bg[:, :, 1] = 0.03 + nebula * 0.9
    bg[:, :, 2] = 0.025 + nebula * 0.7

    # Add a few crisp stars
    for sx, sy, amp in [(30, 35, 0.75), (90, 40, 0.65), (64, 64, 0.9), (45, 95, 0.6), (100, 100, 0.8)]:
        sr2 = (x - sx) ** 2 + (y - sy) ** 2
        star = amp * np.exp(-sr2 / (2.0 * 1.6**2))
        bg[:, :, 0] += star
        bg[:, :, 1] += star * 0.95
        bg[:, :, 2] += star * 0.9

    noise = rng.normal(0.0, 0.002, size=bg.shape).astype(np.float32)
    return np.clip(bg + noise, 0.0, 1.0)


def test_compute_rgb_histogram_256_linear_and_log() -> None:
    """Verifies 256-bin float32 linear histogram returns both log and linear scales."""
    frame = _make_linear_nebula_frame()
    hist = _compute_rgb_histogram(frame, bins=256)

    assert hist["bins"] == 256
    assert hist["domain"] == "linear"
    for key in ("r", "g", "b"):
        assert len(hist[key]) == 256
        assert len(hist["log"][key]) == 256
        assert len(hist["linear"][key]) == 256
        assert hist[key] == hist["log"][key]
        assert min(hist["log"][key]) >= 0 and max(hist["log"][key]) <= 100
        assert min(hist["linear"][key]) >= 0 and max(hist["linear"][key]) <= 100

    # Background is around 0.025..0.04 -> bins 6..12 should have peak energy, not bright bins
    peak_bin_r = int(np.argmax(hist["linear"]["r"]))
    assert 3 <= peak_bin_r <= 25
    # Log scale should lift faint nebula/star tail higher than linear scale
    assert sum(hist["log"]["r"][30:]) > sum(hist["linear"]["r"][30:])


def test_mtf_linked_vs_unlinked_rgb() -> None:
    """Verifies linked RGB MTF preserves channel cast while unlinked MTF neutralizes per-channel backgrounds."""
    rng = np.random.default_rng(7)
    img = np.zeros((128, 128, 3), dtype=np.float32)
    img[:, :, 0] = np.clip(0.16 + rng.normal(0, 0.015, (128, 128)), 0.0, 1.0)
    img[:, :, 1] = np.clip(0.11 + rng.normal(0, 0.015, (128, 128)), 0.0, 1.0)
    img[:, :, 2] = np.clip(0.08 + rng.normal(0, 0.015, (128, 128)), 0.0, 1.0)

    linked = auto_stretch(img, target_bg=0.25, preserve_saturation=False, linked_rgb=True)
    unlinked = auto_stretch(img, target_bg=0.25, preserve_saturation=False, linked_rgb=False)

    # Linked preserves strong R > G > B ordering
    linked_meds = [float(np.median(linked[:, :, c])) for c in range(3)]
    assert linked_meds[0] > linked_meds[1] + 20.0
    assert linked_meds[1] > linked_meds[2] + 15.0

    # Unlinked aligns all three channels near target_bg (~0.25 * 255 = 64)
    unlinked_meds = [float(np.median(unlinked[:, :, c])) for c in range(3)]
    assert max(unlinked_meds) - min(unlinked_meds) < 12.0
    for med in unlinked_meds:
        assert 45.0 <= med <= 85.0


def test_manual_histogram_stretch_ordering_and_effect() -> None:
    """Verifies manual black/midtone/white stretch enforces valid order and visibly transforms pixels."""
    frame = _make_linear_nebula_frame()

    # Lower midtone (0.15) should produce a noticeably brighter image than higher midtone (0.75)
    bright = manual_histogram_stretch(frame, black=0.02, midtone=0.15, white=0.95, mode="mtf")
    dark = manual_histogram_stretch(frame, black=0.02, midtone=0.75, white=0.95, mode="mtf")
    assert float(np.mean(bright)) > float(np.mean(dark)) + 20.0

    # Invalid reversed handles must be sanitized cleanly without raising
    sanitized = manual_histogram_stretch(frame, black=0.8, midtone=0.2, white=0.1, mode="mtf")
    assert sanitized.shape == frame.shape
    assert sanitized.dtype == np.uint8

    auto_levels = compute_auto_histogram_levels(frame, target_bg=0.22)
    assert 0.0 <= auto_levels["black"] < auto_levels["midtone"] < auto_levels["white"] <= 1.0


def test_session_histogram_is_pre_stretch_linear_and_modes_respond() -> None:
    """Verifies session telemetry histogram reflects pre-stretch linear stack and all 4 modes respond to controls."""
    local_session = AstrophotographySession()
    frame = _make_linear_nebula_frame()
    local_session.stacker.add_frame(frame)

    res_base = local_session.render_master_preview()
    hist_base = res_base["telemetry"]["histogram"]
    assert hist_base["bins"] == 256
    assert hist_base["domain"] == "linear"
    assert len(hist_base["log"]["r"]) == 256
    assert len(hist_base["linear"]["r"]) == 256
    assert "autoLevels" in hist_base

    # Changing post-stretch photographic grading (exposure) must NOT change pre-stretch linear histogram
    res_exposed = local_session.update_render_settings({"exposure": 1.2})
    assert res_exposed["telemetry"]["histogram"]["linear"] == hist_base["linear"]
    assert res_exposed["telemetry"]["histogram"]["log"] == hist_base["log"]

    # Verify Simple-mode active transfer parameters visibly change stretch output in all 4 modes
    linear_img = local_session.last_processed_linear
    assert linear_img is not None

    # 1. Arcsinh (asinhBeta)
    local_session.render_settings.update({"stretchMode": "asinh", "histAuto": True, "revealDeepSky": True})
    local_session.render_settings["asinhBeta"] = 10.0
    out_a1 = local_session._apply_stretch(linear_img)
    local_session.render_settings["asinhBeta"] = 180.0
    out_a2 = local_session._apply_stretch(linear_img)
    assert not np.array_equal(out_a1, out_a2)

    # 2. MTF (targetBg + linked/unlinked)
    local_session.render_settings.update({"stretchMode": "mtf", "histAuto": True, "mtfLinked": True})
    local_session.render_settings["targetBg"] = 0.12
    out_m1 = local_session._apply_stretch(linear_img)
    local_session.render_settings["targetBg"] = 0.45
    out_m2 = local_session._apply_stretch(linear_img)
    assert float(np.mean(out_m2)) > float(np.mean(out_m1)) + 15.0

    # 3. GHS (ghsD)
    local_session.render_settings.update({"stretchMode": "ghs", "histAuto": True})
    local_session.render_settings["ghsD"] = 1.0
    out_g1 = local_session._apply_stretch(linear_img)
    local_session.render_settings["ghsD"] = 8.0
    out_g2 = local_session._apply_stretch(linear_img)
    assert not np.array_equal(out_g1, out_g2)

    # 4. Linear (histMidtone with histAuto=False)
    local_session.render_settings.update({"stretchMode": "linear", "histAuto": False, "histBlack": 0.0, "histWhite": 1.0})
    local_session.render_settings["histMidtone"] = 0.75
    out_l1 = local_session._apply_stretch(linear_img)
    local_session.render_settings["histMidtone"] = 0.15
    out_l2 = local_session._apply_stretch(linear_img)
    assert float(np.mean(out_l2)) > float(np.mean(out_l1)) + 20.0


def test_reprocess_api_accepts_live_histogram_settings() -> None:
    """Verifies /api/reprocess persists mtfLinked and manual histogram handles."""
    assert "mtfLinked" in DEFAULT_RENDER_SETTINGS
    assert "histBlack" in DEFAULT_RENDER_SETTINGS
    assert "histMidtone" in DEFAULT_RENDER_SETTINGS
    assert "histWhite" in DEFAULT_RENDER_SETTINGS
    assert "histAuto" in DEFAULT_RENDER_SETTINGS

    session.reset()
    frame = _make_linear_nebula_frame()
    session.stacker.add_frame(frame)

    with TestClient(app) as client:
        resp = client.post(
            "/api/reprocess",
            json={
                "stretchMode": "mtf",
                "mtfLinked": False,
                "histAuto": False,
                "histBlack": 0.04,
                "histMidtone": 0.28,
                "histWhite": 0.96,
            },
        )
        assert resp.status_code == 200
        body = resp.json()
        rs = body["telemetry"]["renderSettings"]
        assert rs["stretchMode"] == "mtf"
        assert rs["mtfLinked"] is False
        assert rs["histAuto"] is False
        assert abs(rs["histBlack"] - 0.04) < 1e-4
        assert abs(rs["histMidtone"] - 0.28) < 1e-4
        assert abs(rs["histWhite"] - 0.96) < 1e-4
        assert body["telemetry"]["histogram"]["bins"] == 256
        assert body["telemetry"]["histogram"]["domain"] == "linear"

    session.reset()
