"""Physically realistic synthetic deep-sky sub-exposure simulator.

Generates aligned RGB sub-exposures for iconic deep-sky targets ("orion", "andromeda",
"cygnus") with fixed celestial coordinates per target, realistic sub-pixel periodic
mount drift, per-frame shot/read noise, urban light-pollution gradients, and
periodic LEO satellite trails so full pipeline alignment, rejection, and stacking
can be exercised deterministically offline.
"""

from __future__ import annotations

import math
from functools import lru_cache
from typing import Literal, Tuple

import cv2
import numpy as np

TargetType = Literal["orion", "andromeda", "cygnus"]


@lru_cache(maxsize=6)
def _build_celestial_canvas(target: str, width: int, height: int) -> np.ndarray:
    """Renders a fixed noiseless deep-sky master canvas in linear float32 RGB."""
    target_key = target.lower().strip()
    if target_key not in ("orion", "andromeda", "cygnus"):
        target_key = "orion"

    seed_map = {"orion": 4201, "andromeda": 7731, "cygnus": 9103}
    rng = np.random.default_rng(seed_map[target_key])

    y_grid, x_grid = np.mgrid[0:height, 0:width].astype(np.float32)
    xn = (x_grid / max(1, width - 1)) * 2.0 - 1.0
    yn = (y_grid / max(1, height - 1)) * 2.0 - 1.0

    canvas = np.zeros((height, width, 3), dtype=np.float32)

    if target_key == "orion":
        # M42 Emission Nebula: OIII cyan-teal core + H-alpha crimson wing filaments + Trapezium
        r_core = np.sqrt((xn * 1.15) ** 2 + (yn * 1.2) ** 2)
        core = np.exp(-(r_core ** 2) / 0.14)
        wing_a = np.exp(-((xn - 0.18 + 0.15 * np.sin(yn * 3.0)) ** 2 + (yn - 0.08) ** 2) / 0.24)
        wing_b = np.exp(-((xn + 0.22 - 0.1 * np.cos(yn * 2.5)) ** 2 + (yn + 0.14) ** 2) / 0.28)
        dust_lane = 1.0 - 0.55 * np.exp(-((xn + 0.08 - 0.35 * yn) ** 2) / 0.018)

        # Delicate wavy filaments
        swirl = 0.5 + 0.5 * np.sin(xn * 9.0 + np.cos(yn * 7.0) * 1.8)
        neb_r = (0.34 * wing_a + 0.28 * wing_b * (0.7 + 0.3 * swirl) + 0.26 * core) * dust_lane
        neb_g = (0.28 * core + 0.11 * wing_a + 0.08 * wing_b) * dust_lane
        neb_b = (0.32 * core + 0.15 * wing_a * (0.6 + 0.4 * swirl) + 0.09 * wing_b) * dust_lane

        canvas[:, :, 0] += neb_r * 0.55
        canvas[:, :, 1] += neb_g * 0.50
        canvas[:, :, 2] += neb_b * 0.52

    elif target_key == "andromeda":
        # M31 Spiral Galaxy rotated 24 deg with golden nucleus and dust lanes
        theta = math.radians(-24.0)
        xr = xn * math.cos(theta) - yn * math.sin(theta)
        yr = xn * math.sin(theta) + yn * math.cos(theta)
        ell_r = np.sqrt((xr / 0.85) ** 2 + (yr / 0.30) ** 2)

        nucleus = 0.46 * np.exp(-(ell_r ** 2) / 0.045)
        disk = 0.22 * np.exp(-ell_r * 2.6)
        spiral = 0.5 + 0.5 * np.cos(2.0 * np.arctan2(yr / 0.30, xr / 0.85 + 1e-4) - 6.5 * np.log1p(ell_r * 3.0))
        dust = 1.0 - 0.42 * np.exp(-((ell_r - 0.48) ** 2) / 0.012) * (1.0 - spiral)

        canvas[:, :, 0] += (nucleus * 1.00 + disk * (0.75 + 0.35 * spiral)) * dust
        canvas[:, :, 1] += (nucleus * 0.86 + disk * (0.66 + 0.38 * spiral)) * dust
        canvas[:, :, 2] += (nucleus * 0.62 + disk * (0.62 + 0.52 * spiral)) * dust

    else:
        # NGC 7000 Cygnus Wall: dramatic H-alpha ionization wall
        wall_edge = 0.12 * np.sin(yn * 4.5) + 0.06 * np.cos(yn * 11.0) - 0.05 * yn
        front = 1.0 / (1.0 + np.exp(-14.0 * (xn - wall_edge)))
        glow = front * np.exp(-((xn - wall_edge - 0.28) ** 2) / 0.32 - (yn ** 2) / 0.75)
        ridge = np.exp(-((xn - wall_edge) ** 2) / 0.025) * np.exp(-(yn ** 2) / 0.8)

        canvas[:, :, 0] += 0.42 * glow + 0.25 * ridge
        canvas[:, :, 1] += 0.12 * glow + 0.14 * ridge
        canvas[:, :, 2] += 0.16 * glow + 0.18 * ridge

    # Add dense catalog of realistic stars with Planck blue-white-amber colors
    num_stars = 95
    margin = 28
    xs = rng.uniform(margin, width - margin, num_stars)
    ys = rng.uniform(margin, height - margin, num_stars)
    fluxes = rng.uniform(0.28, 0.96, num_stars)
    sigmas = rng.uniform(1.25, 2.05, num_stars)
    temps = rng.uniform(0.0, 1.0, num_stars)  # 0=cool amber, 1=hot O/B blue-white

    for x0, y0, flux, sig, temp in zip(xs, ys, fluxes, sigmas, temps):
        # Compute PSF only in local bounding box for fast deterministic canvas synthesis
        rad = int(math.ceil(4.5 * sig))
        x_lo = max(0, int(x0) - rad)
        x_hi = min(width, int(x0) + rad + 1)
        y_lo = max(0, int(y0) - rad)
        y_hi = min(height, int(y0) + rad + 1)
        if x_hi <= x_lo or y_hi <= y_lo:
            continue

        yy, xx = np.mgrid[y_lo:y_hi, x_lo:x_hi].astype(np.float32)
        psf = flux * np.exp(-((xx - x0) ** 2 + (yy - y0) ** 2) / (2.0 * sig * sig))

        # Blackbody chromaticity
        c_r = float(0.75 + 0.35 * (1.0 - temp))
        c_g = float(0.84 + 0.12 * temp)
        c_b = float(0.58 + 0.52 * temp)
        canvas[y_lo:y_hi, x_lo:x_hi, 0] += psf * c_r
        canvas[y_lo:y_hi, x_lo:x_hi, 1] += psf * c_g
        canvas[y_lo:y_hi, x_lo:x_hi, 2] += psf * c_b

    return np.clip(canvas, 0.0, 1.0).astype(np.float32)


class DeepSkySimulator:
    """Generates calibrated-ready synthetic sub-exposures with mount drift, noise, skyglow & satellites."""

    def __init__(
        self,
        target: str = "orion",
        width: int = 512,
        height: int = 512,
    ) -> None:
        self.target = target.lower().strip() if target else "orion"
        self.width = int(width)
        self.height = int(height)

    def render_frame_array(
        self,
        frame_idx: int,
        inject_satellite: Optional[bool] = None,
    ) -> Tuple[np.ndarray, Tuple[float, float], bool]:
        """Renders a single synthetic RGB float32 sub-exposure and returns (frame, (dx, dy), has_sat)."""
        base = _build_celestial_canvas(self.target, self.width, self.height)

        # Realistic periodic mount tracking error + linear drift
        dx = float(1.4 * math.sin(frame_idx * 0.45) + 0.35 * frame_idx)
        dy = float(-0.25 * frame_idx + 0.9 * math.cos(frame_idx * 0.35))
        mat = np.float32([[1.0, 0.0, dx], [0.0, 1.0, dy]])
        shifted = cv2.warpAffine(
            base,
            mat,
            (self.width, self.height),
            flags=cv2.INTER_LINEAR,
            borderMode=cv2.BORDER_CONSTANT,
            borderValue=(0.0, 0.0, 0.0),
        )

        # 2nd-order urban skyglow gradient dome
        yn, xn = np.mgrid[-1:1:complex(0, self.height), -1:1:complex(0, self.width)].astype(np.float32)
        glow_base = 0.045 + 0.025 * xn + 0.022 * yn + 0.015 * (xn ** 2) + 0.012 * (yn ** 2)
        shifted[:, :, 0] += glow_base * 1.18
        shifted[:, :, 1] += glow_base * 1.02
        shifted[:, :, 2] += glow_base * 0.85

        # Occasional LEO satellite trail (every 4th frame by default after frame 1)
        has_sat = bool(inject_satellite) if inject_satellite is not None else (frame_idx >= 2 and frame_idx % 4 == 2)
        if has_sat:
            streak = np.zeros((self.height, self.width), dtype=np.float32)
            offset = (frame_idx * 37) % 140
            p1 = (int(24), int(60 + offset))
            p2 = (int(self.width - 24), int(min(self.height - 24, 210 + offset)))
            cv2.line(streak, p1, p2, 0.82, thickness=2)
            streak = cv2.GaussianBlur(streak, (3, 3), 0)
            shifted += streak[:, :, np.newaxis]

        # Independent per-frame sensor read + shot noise
        target_offset = sum(ord(ch) for ch in self.target)
        rng = np.random.default_rng(10000 + frame_idx * 31 + target_offset)
        shot_std = 0.012 + 0.018 * np.sqrt(np.clip(shifted, 0.0, 1.0))
        noise = rng.normal(0.0, 1.0, shifted.shape).astype(np.float32) * shot_std.astype(np.float32)

        sub = np.clip(shifted + noise, 0.0, 1.0).astype(np.float32)
        return sub, (round(dx, 2), round(dy, 2)), has_sat

    def render_frame_bytes(
        self,
        frame_idx: int,
        ext: str = ".png",
        inject_satellite: Optional[bool] = None,
    ) -> Tuple[bytes, str, Tuple[float, float], bool]:
        """Renders a sub-exposure and encodes it to lossless PNG or JPEG bytes."""
        sub, drift, has_sat = self.render_frame_array(frame_idx, inject_satellite=inject_satellite)
        rgb_u8 = np.clip(sub * 255.0, 0, 255).astype(np.uint8)
        bgr_u8 = cv2.cvtColor(rgb_u8, cv2.COLOR_RGB2BGR)

        fmt = ext.lower()
        if fmt in (".jpg", ".jpeg", "jpg", "jpeg"):
            ok, buf = cv2.imencode(".jpg", bgr_u8, [cv2.IMWRITE_JPEG_QUALITY, 95])
            suffix = "jpg"
        else:
            ok, buf = cv2.imencode(".png", bgr_u8)
            suffix = "png"

        if not ok:
            raise RuntimeError("Failed to encode synthetic deep-sky sub-exposure.")

        filename = f"{self.target}_sub_{frame_idx + 1:04d}.{suffix}"
        return buf.tobytes(), filename, drift, has_sat
