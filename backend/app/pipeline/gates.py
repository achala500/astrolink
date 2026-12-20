"""Star quality gating and astrometric PSF diagnostics for astrophotography frames.

Provides:
1. Star eccentricity validation (wind jitter / tracking smear detection).
2. Sub-pixel star FWHM and Half-Flux Radius (HFR) measurement across the full field
   and in a 3x3 optical aberration zone grid.
3. Single-star PSF inspector with radial flux profile vs theoretical Gaussian fit.
4. Rolling FWHM tracking for thermal / dew focus drift alerts.
5. Intelligent photometric subframe quality scoring and weighting.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
from typing import Any
from collections.abc import Iterator

import cv2
import numpy as np


@dataclass
class GateResult:
    """Result of a quality gate evaluation with dual boolean and tuple compatibility."""

    passed: bool
    value: float
    details: dict[str, Any] = field(default_factory=dict)

    def __bool__(self) -> bool:
        return self.passed

    def __iter__(self) -> Iterator[Any]:
        yield self.passed
        yield self.value


def _normalize_to_uint8(image: np.ndarray) -> np.ndarray:
    """Safely converts an input image to uint8 while preserving faint linear stars."""
    if image.dtype == np.uint8:
        return image.copy()

    img = image.astype(np.float32)
    min_val = float(np.percentile(img, 0.5))
    max_val = float(np.percentile(img, 99.95))

    if max_val <= min_val:
        min_val, max_val = float(np.min(img)), float(np.max(img))

    if max_val > min_val:
        scaled = np.clip((img - min_val) / (max_val - min_val) * 255.0, 0.0, 255.0)
        return scaled.astype(np.uint8)
    return np.zeros(img.shape, dtype=np.uint8)


def check_star_eccentricity(
    gray: np.ndarray,
    max_eccentricity: float = 0.60,
    min_stars: int = 3,
) -> GateResult:
    """Fits ellipses to detected stars via contours and evaluates eccentricity.

    Computes e = sqrt(1 - (b / a)^2) where a and b are semi-major and semi-minor axes.
    Rejects frames with oblong/smeared stars caused by wind jitter or tracking error.
    """
    if gray.ndim != 2:
        raise ValueError(f"Expected 2D grayscale image, got shape {gray.shape}")

    u8 = _normalize_to_uint8(gray)

    bg_median = float(np.median(u8))
    bg_mad = float(np.median(np.abs(u8 - bg_median)))
    thresh_val = int(min(254, max(15, bg_median + 2.5 * max(1.0, 1.4826 * bg_mad))))

    _, binary = cv2.threshold(u8, thresh_val, 255, cv2.THRESH_BINARY)
    contours, _ = cv2.findContours(binary, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

    eccentricities: list[float] = []

    for cnt in contours:
        if len(cnt) < 5:
            continue

        area = cv2.contourArea(cnt)
        if area < 4 or area > 5000:
            continue

        try:
            ellipse = cv2.fitEllipse(cnt)
            (_, _), (d1, d2), _ = ellipse
            major = max(d1, d2) / 2.0
            minor = min(d1, d2) / 2.0

            if major < 0.5:
                continue

            ratio = min(1.0, minor / major)
            e = float(np.sqrt(max(0.0, 1.0 - (ratio**2))))
            eccentricities.append(e)
        except cv2.error:
            continue

    if len(eccentricities) < min_stars:
        return GateResult(
            passed=False,
            value=1.0,
            details={
                "star_count": len(eccentricities),
                "reason": "Insufficient stars detected for eccentricity assessment",
            },
        )

    median_ecc = float(np.median(eccentricities))
    mean_ecc = float(np.mean(eccentricities))
    passed = median_ecc <= max_eccentricity

    return GateResult(
        passed=passed,
        value=median_ecc,
        details={
            "star_count": len(eccentricities),
            "median_eccentricity": median_ecc,
            "mean_eccentricity": mean_ecc,
            "max_eccentricity_threshold": max_eccentricity,
        },
    )


def compute_fwhm(crop: np.ndarray) -> float:
    """Computes the Full Width at Half Maximum (FWHM) diameter of a centered target star.

    Uses 2D moment-based dispersion estimation calibrated to a Gaussian PSF:
    FWHM = 2 * sqrt(2 * ln(2)) * sigma ≈ 2.35482 * sigma.
    """
    if crop.ndim != 2:
        raise ValueError(f"Expected 2D crop array, got shape {crop.shape}")

    arr = crop.astype(np.float64)
    h, w = arr.shape

    border_pixels = np.concatenate(
        [arr[0, :], arr[-1, :], arr[:, 0], arr[:, -1]]
    )
    bg = float(np.median(border_pixels))
    sub = np.maximum(0.0, arr - bg)

    total_flux = float(np.sum(sub))
    if total_flux <= 1e-6:
        return 0.0

    y_indices, x_indices = np.indices((h, w), dtype=np.float64)
    x_cen = float(np.sum(x_indices * sub) / total_flux)
    y_cen = float(np.sum(y_indices * sub) / total_flux)

    var_x = float(np.sum(((x_indices - x_cen) ** 2) * sub) / total_flux)
    var_y = float(np.sum(((y_indices - y_cen) ** 2) * sub) / total_flux)

    sigma = np.sqrt(max(0.01, (var_x + var_y) / 2.0))
    return float(2.3548200450309493 * sigma)


def _compute_star_metrics(crop: np.ndarray) -> tuple[float, float, float, float, float, float]:
    """Computes (fwhm, hfr, eccentricity, x_cen, y_cen, local_snr) for a star cutout."""
    arr = crop.astype(np.float64)
    h, w = arr.shape
    border_pixels = np.concatenate([arr[0, :], arr[-1, :], arr[:, 0], arr[:, -1]])
    bg = float(np.median(border_pixels))
    bg_mad = float(np.median(np.abs(border_pixels - bg)))
    bg_sigma = float(max(1e-5, 1.4826 * bg_mad))

    sub = np.maximum(0.0, arr - bg)
    peak = float(np.max(sub))
    if peak <= 1e-6:
        return 0.0, 0.0, 0.0, w / 2.0, h / 2.0, 0.0

    y_idx, x_idx = np.indices((h, w), dtype=np.float64)
    cy0, cx0 = np.unravel_index(int(np.argmax(sub)), sub.shape)
    radii0 = np.sqrt((x_idx - cx0) ** 2 + (y_idx - cy0) ** 2)
    aperture_r = max(4.5, min(8.5, float(min(h, w)) * 0.45))

    # Suppress corner sky read-noise and distant field stars outside aperture
    core = np.where((radii0 <= aperture_r) & (sub > 1.5 * bg_sigma), sub, 0.0)
    total_flux = float(np.sum(core))
    if total_flux <= 1e-6:
        core = np.where(radii0 <= aperture_r, sub, 0.0)
        total_flux = float(np.sum(core))
    if total_flux <= 1e-6:
        return 0.0, 0.0, 0.0, w / 2.0, h / 2.0, 0.0

    x_cen = float(np.sum(x_idx * core) / total_flux)
    y_cen = float(np.sum(y_idx * core) / total_flux)

    dx = x_idx - x_cen
    dy = y_idx - y_cen
    mxx = float(np.sum((dx * dx) * core) / total_flux)
    myy = float(np.sum((dy * dy) * core) / total_flux)
    mxy = float(np.sum((dx * dy) * core) / total_flux)

    sigma = float(np.sqrt(max(0.01, (mxx + myy) / 2.0)))
    fwhm = float(2.3548200450309493 * sigma)

    # Half-Flux Radius (HFR): flux-weighted mean radius
    radii = np.sqrt(dx * dx + dy * dy)
    hfr = float(np.sum(radii * core) / total_flux)

    # Moment-based eccentricity
    trace = mxx + myy
    det_term = float(np.sqrt(max(0.0, (mxx - myy) ** 2 + 4.0 * mxy * mxy)))
    lam1 = max(1e-8, 0.5 * (trace + det_term))
    lam2 = max(1e-8, 0.5 * (trace - det_term))
    ecc = float(np.sqrt(max(0.0, 1.0 - (lam2 / lam1))))

    local_snr = float(peak / bg_sigma)
    return fwhm, hfr, ecc, x_cen, y_cen, local_snr


def measure_field_fwhm(
    gray: np.ndarray,
    max_stars: int = 40,
) -> tuple[float, dict[str, Any]]:
    """Detects isolated stars across the field and measures true stellar PSF FWHM, HFR, and 3x3 zone tilt."""
    if gray.ndim != 2:
        raise ValueError(f"Expected 2D grayscale image, got shape {gray.shape}")

    arr = gray.astype(np.float32, copy=False)
    h, w = arr.shape
    half = 10  # 21x21 cutout window

    if h < 2 * half + 4 or w < 2 * half + 4:
        val = compute_fwhm(arr)
        return val, {"star_count": 1 if val > 0 else 0, "hfr": val / 2.0, "zone_grid_3x3": [[round(val, 2)] * 3] * 3}

    # Subtract coarse smooth background so nebula / city glow gradients don't hide or bloat local star peaks
    smooth_bg = cv2.GaussianBlur(arr, (31, 31), 0)
    hp = np.maximum(0.0, arr - smooth_bg)

    med = float(np.median(hp))
    mad = float(np.median(np.abs(hp - med)))
    sigma = float(max(1e-5, 1.4826 * mad))

    local_max = cv2.dilate(hp, np.ones((9, 9), dtype=np.float32))
    peaks = (hp == local_max) & (hp > med + 4.0 * sigma) & (arr < 0.96)
    ys, xs = np.where(peaks)

    if len(ys) < 3:
        peaks = (hp == local_max) & (hp > med + 2.5 * sigma)
        ys, xs = np.where(peaks)

    candidates = sorted(
        [(float(hp[y, x]), int(y), int(x)) for y, x in zip(ys, xs) if half <= y < h - half and half <= x < w - half],
        reverse=True,
    )

    fwhms: list[float] = []
    hfrs: list[float] = []
    zone_bins: list[list[list[float]]] = [[[] for _ in range(3)] for _ in range(3)]

    for _, cy, cx in candidates[: max_stars * 2]:
        cutout = arr[cy - half : cy + half + 1, cx - half : cx + half + 1]
        star_fwhm, star_hfr, _, _, _, star_snr = _compute_star_metrics(cutout)
        if 0.6 <= star_fwhm <= 18.0 and star_snr >= 3.0:
            fwhms.append(star_fwhm)
            hfrs.append(star_hfr)
            zy = min(2, int((cy * 3) / h))
            zx = min(2, int((cx * 3) / w))
            zone_bins[zy][zx].append(star_fwhm)
            if len(fwhms) >= max_stars:
                break

    if not fwhms:
        # Mild fallback using raw center crop only if zero peaks crossed threshold
        return 0.0, {
            "star_count": 0,
            "median_fwhm": 0.0,
            "median_hfr": 0.0,
            "zone_grid_3x3": [[0.0, 0.0, 0.0] for _ in range(3)],
        }

    med_fwhm = float(np.median(fwhms))
    med_hfr = float(np.median(hfrs))
    zone_grid = [
        [
            round(float(np.median(zone_bins[r][c])), 2) if zone_bins[r][c] else round(med_fwhm, 2)
            for c in range(3)
        ]
        for r in range(3)
    ]

    return med_fwhm, {
        "star_count": len(fwhms),
        "median_fwhm": round(med_fwhm, 3),
        "median_hfr": round(med_hfr, 3),
        "min_fwhm": round(float(np.min(fwhms)), 3),
        "max_fwhm": round(float(np.max(fwhms)), 3),
        "zone_grid_3x3": zone_grid,
    }


def inspect_star_at(
    image_f32: np.ndarray,
    x: int,
    y: int,
    radius: int = 15,
) -> dict[str, Any]:
    """Inspects a star near pixel coordinates (x, y) and computes its radial PSF vs Gaussian fit."""
    if image_f32.ndim == 3:
        lum = (0.2126 * image_f32[:, :, 0] + 0.7152 * image_f32[:, :, 1] + 0.0722 * image_f32[:, :, 2]).astype(np.float32)
    else:
        lum = image_f32.astype(np.float32, copy=False)

    h, w = lum.shape
    cx_req = int(np.clip(x, 0, w - 1))
    cy_req = int(np.clip(y, 0, h - 1))

    # Snap to brightest local peak within +/-8 px
    snap_r = 8
    sy0, sy1 = max(0, cy_req - snap_r), min(h, cy_req + snap_r + 1)
    sx0, sx1 = max(0, cx_req - snap_r), min(w, cx_req + snap_r + 1)
    local_patch = lum[sy0:sy1, sx0:sx1]
    py, px = np.unravel_index(int(np.argmax(local_patch)), local_patch.shape)
    cy = sy0 + int(py)
    cx = sx0 + int(px)

    r = max(6, min(radius, cy, cx, h - 1 - cy, w - 1 - cx))
    if r < 4:
        return {
            "x": cx,
            "y": cy,
            "fwhm": 0.0,
            "hfr": 0.0,
            "eccentricity": 0.0,
            "peakFlux": float(lum[cy, cx]),
            "backgroundFlux": float(np.median(lum)),
            "localSnr": 0.0,
            "radialProfile": [],
            "gaussianFit": [],
        }

    crop = lum[cy - r : cy + r + 1, cx - r : cx + r + 1].astype(np.float64)
    border = np.concatenate([crop[0, :], crop[-1, :], crop[:, 0], crop[:, -1]])
    bg = float(np.median(border))
    fwhm, hfr, ecc, x_cen, y_cen, local_snr = _compute_star_metrics(crop)

    sub = np.maximum(0.0, crop - bg)
    peak_val = float(np.max(sub))
    sigma_px = max(0.35, fwhm / 2.3548200450309493) if fwhm > 0 else 1.5

    yy, xx = np.indices(crop.shape, dtype=np.float64)
    dist = np.sqrt((xx - x_cen) ** 2 + (yy - y_cen) ** 2)

    n_bins = 16
    max_rad = float(min(10.0, r))
    bin_edges = np.linspace(0.0, max_rad, n_bins + 1)
    radial_profile: list[float] = []
    gaussian_fit: list[float] = []

    for i in range(n_bins):
        r0, r1 = bin_edges[i], bin_edges[i + 1]
        r_mid = 0.5 * (r0 + r1)
        mask = (dist >= r0) & (dist < r1)
        if np.any(mask) and peak_val > 1e-6:
            radial_profile.append(round(float(np.clip(np.mean(sub[mask]) / peak_val, 0.0, 1.2)), 4))
        else:
            radial_profile.append(0.0 if i > 0 else 1.0)
        gauss_val = float(np.exp(-(r_mid * r_mid) / (2.0 * sigma_px * sigma_px)))
        gaussian_fit.append(round(gauss_val, 4))

    return {
        "x": round(cx - r + x_cen, 2),
        "y": round(cy - r + y_cen, 2),
        "fwhm": round(fwhm, 3),
        "hfr": round(hfr, 3),
        "eccentricity": round(ecc, 3),
        "peakFlux": round(float(bg + peak_val), 5),
        "backgroundFlux": round(bg, 5),
        "localSnr": round(local_snr, 2),
        "radialProfile": radial_profile,
        "gaussianFit": gaussian_fit,
    }


def compute_subframe_quality(
    gray: np.ndarray,
    fwhm: float,
    eccentricity: float,
    star_count: int,
    ref_star_count: int,
    baseline_fwhm: float | None = None,
    baseline_sigma: float | None = None,
) -> dict[str, Any]:
    """Computes photometric subframe quality score (0..100) and West-Welford weight."""
    arr = gray.astype(np.float32, copy=False)
    p70 = float(np.percentile(arr, 70))
    bg_pixels = arr[arr <= p70]
    if bg_pixels.size < 16:
        bg_pixels = arr

    sky_median = float(np.median(bg_pixels))
    sky_mad = float(np.median(np.abs(bg_pixels - sky_median)))
    sky_sigma = float(max(1e-4, 1.4826 * sky_mad))

    completeness = min(1.2, float(star_count) / float(max(1, ref_star_count)))
    eff_fwhm = max(1.2, float(fwhm) if fwhm > 0 else 2.8)
    ref_f = max(1.2, float(baseline_fwhm) if baseline_fwhm and baseline_fwhm > 0 else eff_fwhm)
    ref_s = max(1e-4, float(baseline_sigma) if baseline_sigma and baseline_sigma > 0 else sky_sigma)

    # Optimal inverse-variance photometric weight normalized to reference baseline
    raw_weight = completeness * ((ref_s / sky_sigma) ** 2) * ((ref_f / eff_fwhm) ** 2)
    ecc_penalty = max(0.35, 1.0 - max(0.0, float(eccentricity) - 0.35))
    weight = float(np.clip(raw_weight * ecc_penalty, 0.15, 2.50))

    # Human-readable quality score 0..100
    sharpness_score = max(0.0, min(40.0, 40.0 * (2.5 / max(1.5, eff_fwhm))))
    roundness_score = max(0.0, min(25.0, 25.0 * (1.0 - min(1.0, float(eccentricity)) / 0.8)))
    transparency_score = max(0.0, min(25.0, 25.0 * min(1.0, completeness)))
    noise_score = max(0.0, min(10.0, 10.0 * min(1.2, ref_s / sky_sigma) / 1.2))
    quality_score = round(float(np.clip(sharpness_score + roundness_score + transparency_score + noise_score, 0.0, 100.0)), 1)

    return {
        "sky_median": round(sky_median, 5),
        "sky_sigma": round(sky_sigma, 5),
        "completeness": round(completeness, 3),
        "weight": round(weight, 4),
        "quality_score": quality_score,
    }


class RollingFWHMTracker:
    """Tracks star FWHM across a rolling window and detects optical blur drift.

    Maintains a deque(maxlen=5). If an incoming FWHM expands >25% above the baseline
    average of preceding measurements, triggers an optical blur alert (dew or focus drift).
    """

    def __init__(self, maxlen: int = 5, blur_threshold_ratio: float = 0.25):
        self.history: deque[float] = deque(maxlen=maxlen)
        self.blur_threshold_ratio = blur_threshold_ratio
        self.last_alert: bool = False
        self.last_ratio: float = 0.0

    def add_measurement(self, fwhm: float) -> tuple[bool, float, str]:
        """Adds a new FWHM measurement and checks for blur condition."""
        fwhm_val = float(fwhm)

        if len(self.history) < 2:
            self.history.append(fwhm_val)
            self.last_alert = False
            self.last_ratio = 0.0
            return False, fwhm_val, "Baseline initializing"

        baseline = float(np.mean(self.history))
        expansion_ratio = (fwhm_val - baseline) / max(1e-4, baseline)
        self.last_ratio = expansion_ratio

        is_alert = expansion_ratio > self.blur_threshold_ratio
        self.last_alert = is_alert

        self.history.append(fwhm_val)

        if is_alert:
            msg = (
                f"Optical blur alert: FWHM expanded by {expansion_ratio * 100:.1f}% "
                f"(current: {fwhm_val:.2f}px, baseline: {baseline:.2f}px) - thermal/dew drift"
            )
        else:
            msg = f"FWHM nominal: {fwhm_val:.2f}px (baseline: {baseline:.2f}px)"

        return is_alert, baseline, msg

    def is_alert_active(self) -> bool:
        """Returns True if the most recent measurement triggered an alert."""
        return self.last_alert

    def get_baseline(self) -> float:
        """Returns the mean of the stored history."""
        if not self.history:
            return 0.0
        return float(np.mean(self.history))
