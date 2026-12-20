"""Non-destructive optical & photographic post-processing engine for AstroLink.

Supports both plain-language adjustments (brightness, contrast, warmth, shrink stars,
pop nebulae) and advanced precision controls (Generalized Hyperbolic Stretch, PCHIP
monotonic spline Tone Curves, wavelet detail sharpening, SHO/HOO palettes, and geometric
rotation/crop) on float32/uint8 astronomical images.
"""

from __future__ import annotations

import logging
from typing import Any, Dict, List

import cv2
import numpy as np
from scipy.interpolate import PchipInterpolator

logger = logging.getLogger("astrolink.editor")


def apply_star_reduction(image_f32: np.ndarray, amount: float = 0.0) -> np.ndarray:
    """Reduces bloated stellar halos selectively via morphological top-hat masking."""
    amt = float(np.clip(amount, 0.0, 1.0))
    if amt <= 1e-4:
        return np.clip(image_f32.astype(np.float32, copy=False), 0.0, 1.0)

    img = np.clip(image_f32.astype(np.float32, copy=False), 0.0, 1.0)
    lum = (
        0.2126 * img[:, :, 0] + 0.7152 * img[:, :, 1] + 0.0722 * img[:, :, 2]
        if img.ndim == 3 and img.shape[2] >= 3
        else (img[:, :, 0] if img.ndim == 3 else img)
    ).astype(np.float32)

    # Top-hat isolates compact stellar cores while leaving extended nebulosity unmasked
    bg_open = cv2.morphologyEx(lum, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9)))
    star_excess = np.maximum(0.0, lum - bg_open)
    med = float(np.median(star_excess))
    mad = float(np.median(np.abs(star_excess - med)))
    sigma = float(max(1e-5, 1.4826 * mad))

    mask = np.clip((star_excess - (med + 2.5 * sigma)) / max(1e-4, 4.0 * sigma), 0.0, 1.0)
    mask = cv2.GaussianBlur(mask, (5, 5), 0.0)

    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    if img.ndim == 3:
        eroded = cv2.erode(img, kernel, iterations=1)
        blend = (amt * mask)[:, :, np.newaxis]
    else:
        eroded = cv2.erode(img, kernel, iterations=1)
        blend = amt * mask

    out = img * (1.0 - blend) + eroded * blend
    return np.clip(out, 0.0, 1.0).astype(np.float32)


def apply_wavelet_clarity(
    image_f32: np.ndarray,
    sharpen: float = 0.0,
    clarity: float = 0.0,
) -> np.ndarray:
    """Applies fine-scale unsharp detail enhancement and mid-scale local clarity."""
    sh = float(np.clip(sharpen, 0.0, 1.0))
    cl = float(np.clip(clarity, -0.5, 1.0))
    if sh <= 1e-4 and abs(cl) <= 1e-4:
        return np.clip(image_f32.astype(np.float32, copy=False), 0.0, 1.0)

    img = np.clip(image_f32.astype(np.float32, copy=False), 0.0, 1.0)
    lum = (
        0.2126 * img[:, :, 0] + 0.7152 * img[:, :, 1] + 0.0722 * img[:, :, 2]
        if img.ndim == 3 and img.shape[2] >= 3
        else (img[:, :, 0] if img.ndim == 3 else img)
    ).astype(np.float32)

    # Sky protection mask so noise in faint areas isn't amplified
    med = float(np.median(lum))
    mad = float(np.median(np.abs(lum - med)))
    sigma = float(max(1e-5, 1.4826 * mad))
    snr_protect = np.clip((lum - (med + 1.2 * sigma)) / max(1e-4, 2.5 * sigma), 0.0, 1.0)

    out = img.copy()
    if sh > 1e-4:
        blur_fine = cv2.GaussianBlur(out, (0, 0), sigmaX=1.2)
        detail = out - blur_fine
        gate = snr_protect[:, :, np.newaxis] if out.ndim == 3 else snr_protect
        out = np.clip(out + (sh * 0.9) * detail * gate, 0.0, 1.0)

    if abs(cl) > 1e-4:
        blur_mid = cv2.GaussianBlur(out, (0, 0), sigmaX=9.0)
        mid_contrast = out - blur_mid
        gate = snr_protect[:, :, np.newaxis] if out.ndim == 3 else snr_protect
        out = np.clip(out + (cl * 0.55) * mid_contrast * gate, 0.0, 1.0)

    return out.astype(np.float32)


def _ghs_transform(
    x: np.ndarray,
    d_val: float,
    b_val: float,
    sp_val: float,
    hp_val: float,
) -> np.ndarray:
    """Smooth Generalized Hyperbolic Stretch curve normalized over [0, 1]."""
    d = float(np.clip(d_val, 0.0, 12.0))
    if d <= 1e-4:
        return np.clip(x, 0.0, 1.0)

    sp = float(np.clip(sp_val, 0.01, 0.90))
    b = float(np.clip(b_val, 0.1, 8.0))
    hp = float(np.clip(hp_val, sp + 0.05, 1.0))

    # Generalized arcsinh/hyperbolic ramp centered on symmetry point sp with highlight protection
    scaled_left = np.maximum(0.0, sp - x)
    scaled_right = np.maximum(0.0, x - sp)

    def _curve(u: np.ndarray) -> np.ndarray:
        return np.arcsinh(d * np.power(np.maximum(0.0, u), 1.0 / max(0.35, b)))

    norm_hi = float(np.arcsinh(d * ((hp - sp) ** (1.0 / max(0.35, b))))) + float(
        np.arcsinh(d * (sp ** (1.0 / max(0.35, b))))
    )
    if norm_hi <= 1e-6:
        return np.clip(x, 0.0, 1.0)

    anchor = float(_curve(np.array([sp], dtype=np.float32))[0])
    out = np.where(
        x < sp,
        anchor - _curve(scaled_left),
        anchor + _curve(scaled_right),
    )
    return np.clip(out / norm_hi, 0.0, 1.0).astype(np.float32)


def apply_ghs_stretch(
    image_float32: np.ndarray,
    stretch_d: float = 3.5,
    local_b: float = 1.5,
    symmetry_sp: float = 0.12,
    highlight_hp: float = 0.95,
    black_point: float = 0.0,
) -> np.ndarray:
    """Applies Generalized Hyperbolic Stretch preserving RGB star color ratios."""
    img = np.clip(image_float32.astype(np.float32, copy=False), 0.0, 1.0)
    bp = float(np.clip(black_point, 0.0, 0.45))

    if img.ndim == 2:
        med = float(np.median(img))
        c0 = max(bp, med - 2.6 * max(1e-5, 1.4826 * float(np.median(np.abs(img - med)))))
        norm = np.clip((img - c0) / max(1e-5, 1.0 - c0), 0.0, 1.0)
        stretched = _ghs_transform(norm, stretch_d, local_b, symmetry_sp, highlight_hp)
        return (stretched * 255.0).astype(np.uint8)

    if img.ndim == 3:
        lum = (
            0.2126 * img[:, :, 0] + 0.7152 * img[:, :, 1] + 0.0722 * img[:, :, 2]
            if img.shape[2] >= 3
            else img[:, :, 0]
        ).astype(np.float32)
        med = float(np.median(lum))
        mad = float(np.median(np.abs(lum - med)))
        c0 = max(bp, med - 2.6 * max(1e-5, 1.4826 * mad))
        lum_norm = np.clip((lum - c0) / max(1e-5, 1.0 - c0), 0.0, 1.0)
        stretched_lum = _ghs_transform(lum_norm, stretch_d, local_b, symmetry_sp, highlight_hp)

        gain = np.ones_like(lum_norm)
        valid = lum_norm > 1e-6
        gain[valid] = np.clip(stretched_lum[valid] / lum_norm[valid], 0.0, 8.0)

        out = np.empty_like(img)
        for c in range(img.shape[2]):
            ch_norm = np.clip((img[:, :, c] - c0) / max(1e-5, 1.0 - c0), 0.0, 1.0)
            out[:, :, c] = np.clip(ch_norm * gain, 0.0, 1.0)
        return (out * 255.0).astype(np.uint8)

    raise ValueError(f"Expected 2D or 3D image, got shape {img.shape}")


def _sanitize_curve_points(points: Any) -> np.ndarray:
    """Validates and sorts tone curve control points in [0, 1] with strict monotonic x."""
    default = np.array([[0.0, 0.0], [1.0, 1.0]], dtype=np.float64)
    if not isinstance(points, list) or len(points) < 2:
        return default

    cleaned: List[List[float]] = []
    for pt in points:
        if isinstance(pt, (list, tuple)) and len(pt) >= 2:
            try:
                x = float(np.clip(float(pt[0]), 0.0, 1.0))
                y = float(np.clip(float(pt[1]), 0.0, 1.0))
                cleaned.append([x, y])
            except (TypeError, ValueError):
                continue

    if len(cleaned) < 2:
        return default

    cleaned.sort(key=lambda pair: pair[0])
    # Ensure strictly increasing x coordinates
    deduped: List[List[float]] = []
    for x, y in cleaned:
        if not deduped:
            deduped.append([x, y])
        elif x - deduped[-1][0] < 1e-3:
            deduped[-1][1] = y
        else:
            deduped.append([x, y])

    if len(deduped) < 2:
        return default

    return np.array(deduped, dtype=np.float64)


def apply_tone_curve(img_f32: np.ndarray, points: Any) -> np.ndarray:
    """Evaluates a monotonic PCHIP spline tone curve over 256 LUT knots."""
    pts = _sanitize_curve_points(points)
    # Identity shortcut
    if len(pts) == 2 and abs(pts[0][0]) < 1e-4 and abs(pts[0][1]) < 1e-4 and abs(pts[1][0] - 1.0) < 1e-4 and abs(pts[1][1] - 1.0) < 1e-4:
        return img_f32

    interp = PchipInterpolator(pts[:, 0], pts[:, 1], extrapolate=True)
    x_lut = np.linspace(0.0, 1.0, 256, dtype=np.float64)
    y_lut = np.clip(interp(x_lut), 0.0, 1.0).astype(np.float32)

    indices = np.clip(img_f32 * 255.0, 0.0, 255.0)
    idx_lo = np.floor(indices).astype(np.int32)
    idx_hi = np.minimum(255, idx_lo + 1)
    frac = indices - idx_lo
    return np.clip(y_lut[idx_lo] * (1.0 - frac) + y_lut[idx_hi] * frac, 0.0, 1.0).astype(np.float32)


def _apply_palette_mix(rgb: np.ndarray, palette: str) -> np.ndarray:
    """Remaps RGB emission bands cleanly for HOO, SHO Hubble, or Foraxx previews."""
    pal = str(palette or "natural").strip().lower()
    if pal == "natural" or rgb.ndim != 3 or rgb.shape[2] < 3:
        return rgb

    r = rgb[:, :, 0]
    g = rgb[:, :, 1]
    b = rgb[:, :, 2]

    if pal == "hoo":
        # Bicolor H-alpha -> Red, OIII(G+B) -> Cyan
        oiii = 0.55 * g + 0.45 * b
        out = np.stack([r, 0.85 * oiii + 0.15 * r, oiii], axis=2)
    elif pal == "sho":
        # Hubble-inspired synthetic mapping from broadband H-alpha/OIII weights
        out = np.stack([0.85 * r + 0.25 * g, 0.78 * g + 0.22 * r, np.clip(b * 1.15, 0.0, 1.0)], axis=2)
    elif pal == "foraxx":
        ha_oiii = np.sqrt(np.clip(r * np.maximum(g, b), 0.0, 1.0))
        out = np.stack([0.8 * r + 0.25 * ha_oiii, 0.55 * g + 0.45 * ha_oiii, 0.85 * b + 0.15 * g], axis=2)
    else:
        return rgb

    return np.clip(out, 0.0, 1.0).astype(np.float32)


def apply_photographic_grading(rgb_u8: np.ndarray, settings: Dict[str, Any]) -> np.ndarray:
    """Applies non-destructive photographic tonal, color, spline curve, and geometric grading."""
    work = rgb_u8.astype(np.float32) * np.float32(1.0 / 255.0)

    # 1. Black point clip & Exposure EV
    black_pt = float(np.clip(settings.get("blackPoint", 0.0), 0.0, 0.35))
    if black_pt > 1e-4:
        work -= np.float32(black_pt)
        work *= np.float32(1.0 / max(1e-4, 1.0 - black_pt))
        np.clip(work, np.float32(0.0), np.float32(1.0), out=work)

    exposure_ev = float(np.clip(settings.get("exposure", 0.0), -2.5, 2.5))
    if abs(exposure_ev) > 1e-4:
        work *= np.float32(2.0 ** exposure_ev)
        np.clip(work, np.float32(0.0), np.float32(1.0), out=work)

    # 2. Color Balance (Temperature, Tint, Channel Gains, Palette)
    if work.ndim == 3 and work.shape[2] >= 3:
        work = _apply_palette_mix(work, str(settings.get("palette", "natural")))

        gain_r = float(np.clip(settings.get("gainR", 1.0), 0.5, 1.5))
        gain_g = float(np.clip(settings.get("gainG", 1.0), 0.5, 1.5))
        gain_b = float(np.clip(settings.get("gainB", 1.0), 0.5, 1.5))
        temp = float(np.clip(settings.get("temperature", 0.0), -1.0, 1.0))
        tint = float(np.clip(settings.get("tint", 0.0), -1.0, 1.0))

        scale_r = gain_r * (1.0 + 0.22 * temp) * (1.0 + 0.10 * tint)
        scale_g = gain_g * (1.0 - 0.18 * tint)
        scale_b = gain_b * (1.0 - 0.22 * temp) * (1.0 + 0.10 * tint)
        if abs(scale_r - 1.0) > 1e-4 or abs(scale_g - 1.0) > 1e-4 or abs(scale_b - 1.0) > 1e-4:
            work[:, :, 0] *= np.float32(scale_r)
            work[:, :, 1] *= np.float32(scale_g)
            work[:, :, 2] *= np.float32(scale_b)
            np.clip(work, np.float32(0.0), np.float32(1.0), out=work)

    # 3. Highlights & Shadows recovery + Contrast
    highlights = float(np.clip(settings.get("highlights", 0.0), -1.0, 1.0))
    shadows = float(np.clip(settings.get("shadows", 0.0), -1.0, 1.0))
    if abs(highlights) > 1e-4 or abs(shadows) > 1e-4:
        lum = (
            np.float32(0.2126) * work[:, :, 0] + np.float32(0.7152) * work[:, :, 1] + np.float32(0.0722) * work[:, :, 2]
            if work.ndim == 3 and work.shape[2] >= 3
            else work
        )
        if abs(shadows) > 1e-4:
            sh_mask = np.power(np.clip(np.float32(1.0) - lum, np.float32(0.0), np.float32(1.0)), np.float32(2.0))
            sh_boost = np.float32(1.0) + np.float32(shadows * 0.65) * sh_mask
            work *= sh_boost[:, :, np.newaxis] if work.ndim == 3 else sh_boost
            np.clip(work, np.float32(0.0), np.float32(1.0), out=work)
        if abs(highlights) > 1e-4:
            hi_mask = np.power(np.clip(lum, np.float32(0.0), np.float32(1.0)), np.float32(2.0))
            hi_delta = np.float32(highlights * 0.40) * hi_mask
            work += hi_delta[:, :, np.newaxis] if work.ndim == 3 else hi_delta
            np.clip(work, np.float32(0.0), np.float32(1.0), out=work)

    contrast = float(np.clip(settings.get("contrast", 0.0), -1.0, 1.0))
    if abs(contrast) > 1e-4:
        factor = np.float32(1.0 + contrast * 0.85)
        work -= np.float32(0.5)
        work *= factor
        work += np.float32(0.5)
        np.clip(work, np.float32(0.0), np.float32(1.0), out=work)

    # 4. PCHIP Spline Tone Curve (Master + optional per-channel)
    work = apply_tone_curve(work, settings.get("toneCurve"))
    if work.ndim == 3 and work.shape[2] >= 3:
        for ch_idx, key in enumerate(("toneCurveR", "toneCurveG", "toneCurveB")):
            if settings.get(key):
                work[:, :, ch_idx] = apply_tone_curve(work[:, :, ch_idx], settings[key])

    # 5. Vibrance & Saturation
    vibrance = float(np.clip(settings.get("vibrance", 0.0), -1.0, 1.0))
    saturation = float(np.clip(settings.get("saturation", 0.0), -1.0, 1.0))
    if work.ndim == 3 and work.shape[2] >= 3 and (abs(vibrance) > 1e-4 or abs(saturation) > 1e-4):
        r, g, b = work[:, :, 0], work[:, :, 1], work[:, :, 2]
        lum = np.float32(0.2126) * r + np.float32(0.7152) * g + np.float32(0.0722) * b
        max_c = np.maximum(np.maximum(r, g), b)
        min_c = np.minimum(np.minimum(r, g), b)
        cur_sat = max_c - min_c
        # Vibrance protects already saturated regions while boosting faint nebula colors
        sat_scale = np.float32(1.0 + saturation) * (
            np.float32(1.0) + np.float32(vibrance * 0.9) * (np.float32(1.0) - cur_sat)
        )
        np.clip(sat_scale, np.float32(0.0), np.float32(2.5), out=sat_scale)
        lum_3d = lum[:, :, np.newaxis]
        work -= lum_3d
        work *= sat_scale[:, :, np.newaxis]
        work += lum_3d
        np.clip(work, np.float32(0.0), np.float32(1.0), out=work)

    # 6. Geometric Transform (Rotate 90, Straighten, Flip H/V, Normalized Crop)
    rot_q = int(settings.get("rotateQuarter", 0)) % 4
    if rot_q > 0:
        work = np.rot90(work, k=rot_q)

    if bool(settings.get("flipH", False)):
        work = np.fliplr(work)
    if bool(settings.get("flipV", False)):
        work = np.flipud(work)

    straighten = float(np.clip(settings.get("straightenDeg", 0.0), -25.0, 25.0))
    if abs(straighten) > 0.05:
        h, w = work.shape[:2]
        mat = cv2.getRotationMatrix2D((w / 2.0, h / 2.0), straighten, 1.0)
        work = cv2.warpAffine(work, mat, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)

    crop = settings.get("cropRect")
    if isinstance(crop, (list, tuple)) and len(crop) == 4:
        try:
            cx, cy, cw, ch = [float(v) for v in crop]
            cx = float(np.clip(cx, 0.0, 0.9))
            cy = float(np.clip(cy, 0.0, 0.9))
            cw = float(np.clip(cw, 0.1, 1.0 - cx))
            ch = float(np.clip(ch, 0.1, 1.0 - cy))
            if cx > 0.005 or cy > 0.005 or cw < 0.995 or ch < 0.995:
                h, w = work.shape[:2]
                x0 = int(round(cx * w))
                y0 = int(round(cy * h))
                x1 = max(x0 + 8, min(w, int(round((cx + cw) * w))))
                y1 = max(y0 + 8, min(h, int(round((cy + ch) * h))))
                work = work[y0:y1, x0:x1]
        except (TypeError, ValueError):
            pass

    return (np.clip(work, 0.0, 1.0) * 255.0).astype(np.uint8)


def compute_auto_enhance_recipe(linear_img: np.ndarray) -> Dict[str, Any]:
    """Computes an empirical non-destructive grading recipe from real pixel statistics."""
    img = np.clip(linear_img.astype(np.float32, copy=False), 0.0, 1.0)
    if img.ndim == 3 and img.shape[2] >= 3:
        lum = 0.2126 * img[:, :, 0] + 0.7152 * img[:, :, 1] + 0.0722 * img[:, :, 2]
        r_med = float(np.median(img[:, :, 0]))
        g_med = float(np.median(img[:, :, 1]))
        b_med = float(np.median(img[:, :, 2]))
    else:
        lum = img[:, :, 0] if img.ndim == 3 else img
        r_med = g_med = b_med = float(np.median(lum))

    med = float(np.median(lum))
    mad = float(np.median(np.abs(lum - med)))
    sigma = float(max(1e-5, 1.4826 * mad))
    p99 = float(np.percentile(lum, 99.5))

    # Dynamic stretch strength driven by headroom between sky pedestal and 99.5th percentile
    dynamic_span = max(0.02, p99 - med)
    asinh_beta = float(np.clip(round((12.0 / dynamic_span) / 5.0) * 5.0, 15.0, 160.0))
    denoise_strength = float(np.clip(round((sigma / 0.025) * 0.55, 2), 0.25, 0.90))
    green_excess = g_med - 0.5 * (r_med + b_med)

    return {
        "clearCityGlow": med > 0.03,
        "gradientOrder": 2 if med > 0.04 else 1,
        "neuralDenoise": True,
        "denoiseStrength": denoise_strength,
        "scnrGreen": green_excess > 0.002 or True,
        "scnrAmount": 0.70 if green_excess > 0.005 else 0.45,
        "revealDeepSky": True,
        "stretchMode": "asinh",
        "targetBg": 0.18 if med < 0.08 else 0.21,
        "asinhBeta": asinh_beta,
        "exposure": 0.08 if p99 < 0.65 else 0.0,
        "contrast": 0.16,
        "shadows": 0.14 if dynamic_span < 0.35 else 0.06,
        "highlights": -0.18 if p99 > 0.88 else -0.05,
        "vibrance": 0.24,
        "saturation": 0.05,
        "waveletSharpen": 0.22,
        "localClarity": 0.15,
        "starReduction": 0.15,
        "blackPoint": 0.02,
    }
