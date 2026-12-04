"""FastAPI server application for wireless astrophotography field operations.

Features:
1. Captive Portal Bypass (HTTP 204 for iOS, Android, Google, Windows).
2. Hardware-Accelerated Neural & Optical Pipeline:
   - Universal file ingestion (FITS, RAW, Linear DNG, TIFF, JPEG, PNG, WebP).
   - Cached astrometric triangle matching + ORB fallback (`ReferenceAnchor`) with Lanczos-4 warp.
   - Photometric quality-weighted West-Welford streaming stacker with footprint & satellite masking.
   - Multi-scale ONNX Runtime Starlet Wavelet Neural Engine (`AstroNet-Wavelet`).
   - SNR-damped Richardson-Lucy empirical PSF deconvolution, SCNR, and atmospheric dispersion align.
   - Real-time non-destructive reprocessing (`POST /api/reprocess`), star PSF inspector (`GET /api/inspect/star`),
     reference single-sub preview (`GET /api/preview/reference`), and synthetic deep-sky simulator (`POST /api/simulate/burst`).
3. Multi-Format Master Export (`GET /api/export` supporting 16-bit TIFF, 32-bit FITS, and processed PNG).
4. Zero-Config mDNS & Hardware Tethering Daemon integration.
"""

from __future__ import annotations

import asyncio
import base64
import io
import json
import logging
import math
import shutil
import socket
import sys
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional

import cv2
import numpy as np
from fastapi import FastAPI, File, HTTPException, Query, Response, UploadFile, WebSocket, WebSocketDisconnect, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from backend.app.feedback import feedback_manager
from backend.app.hardware.detector import camera_detector
from backend.app.hardware.intervalometer import CameraIntervalometer
from backend.app.hardware.tether import CapturedFrame, GPhotoTetherDaemon
from backend.app.licensing import license_manager
from backend.app.pipeline.alignment import (
    FrameRejectedError,
    ReferenceAnchor,
    align_frame,
    build_reference_anchor,
    count_stars,
)
from backend.app.pipeline.gates import (
    RollingFWHMTracker,
    check_star_eccentricity,
    compute_subframe_quality,
    inspect_star_at,
    measure_field_fwhm,
)
from backend.app.pipeline.gradient import remove_background_gradient
from backend.app.pipeline.ingest import load_universal_frame
from backend.app.pipeline.neural import (
    align_chromatic_channels,
    apply_scnr_color_balance,
    deconvolve_stars_rl,
    neural_engine,
)
from backend.app.pipeline.satellites import detect_satellite_streaks
from backend.app.pipeline.stacker import WelfordStacker
from backend.app.pipeline.stretch import auto_stretch

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
logger = logging.getLogger("astrolink.server")


DEFAULT_RENDER_SETTINGS: Dict[str, Any] = {
    "clearCityGlow": True,
    "gradientOrder": 2,
    "neuralDenoise": True,
    "denoiseStrength": 0.55,
    "deconvolveStars": False,
    "deconvIterations": 4,
    "scnrGreen": True,
    "chromaticAlign": False,
    "revealDeepSky": True,
    "stretchMode": "asinh",  # "asinh" | "mtf" | "linear"
    "targetBg": 0.22,
    "asinhBeta": 65.0,
}


# =====================================================================
# WEBSOCKET CONNECTION MANAGER
# =====================================================================


class ConnectionManager:
    """Manages active WebSocket client connections for real-time field telemetry."""

    def __init__(self) -> None:
        self.active_connections: List[WebSocket] = []

    async def connect(self, websocket: WebSocket) -> None:
        await websocket.accept()
        self.active_connections.append(websocket)
        logger.info("WebSocket client connected. Total clients: %d", len(self.active_connections))

    def disconnect(self, websocket: WebSocket) -> None:
        if websocket in self.active_connections:
            self.active_connections.remove(websocket)
            logger.info("WebSocket client disconnected. Total clients: %d", len(self.active_connections))

    async def broadcast_json(self, data: Dict[str, Any]) -> None:
        """Broadcasts a JSON message to all active WebSocket clients."""
        for connection in list(self.active_connections):
            try:
                await connection.send_json(data)
            except Exception as e:
                logger.debug("Failed to send WebSocket JSON: %s", e)
                self.disconnect(connection)

    async def broadcast_bytes(self, data: bytes) -> None:
        """Broadcasts binary data (e.g. WebP preview bytes) to all clients."""
        for connection in list(self.active_connections):
            try:
                await connection.send_bytes(data)
            except Exception as e:
                logger.debug("Failed to send WebSocket binary: %s", e)
                self.disconnect(connection)


ws_manager = ConnectionManager()
main_event_loop: Optional[asyncio.AbstractEventLoop] = None


def _compute_rgb_histogram(rgb_u8: np.ndarray, bins: int = 64) -> Dict[str, List[int]]:
    """Computes a 64-bin normalized RGB histogram (0..100) for UI display."""
    if rgb_u8.ndim == 2:
        hist = cv2.calcHist([rgb_u8], [0], None, [bins], [0, 256]).ravel()
        max_v = float(np.max(hist)) if float(np.max(hist)) > 0 else 1.0
        norm = [int(round((float(v) / max_v) * 100.0)) for v in hist]
        return {"r": norm, "g": norm, "b": norm}

    channels = []
    for c in range(3):
        h = cv2.calcHist([rgb_u8], [c], None, [bins], [0, 256]).ravel()
        channels.append(h)

    global_max = max(float(np.max(h)) for h in channels)
    if global_max <= 0:
        global_max = 1.0

    # Mild log compression so faint nebula distribution is visible alongside sky background peak
    log_denom = math.log1p(global_max)
    res = {}
    for key, h in zip(("r", "g", "b"), channels):
        res[key] = [int(round((math.log1p(float(v)) / log_denom) * 100.0)) for v in h]
    return res


def _encode_webp_rgb(img_rgb_u8: np.ndarray, quality: int = 88) -> Tuple[Optional[bytes], Optional[str]]:
    """Scales image to max 1080p bounds, converts RGB -> BGR, and encodes WebP."""
    h, w = img_rgb_u8.shape[:2]
    scale = min(1.0, 1920.0 / max(1, w), 1080.0 / max(1, h))
    if scale < 1.0:
        target_w = max(1, int(round(w * scale)))
        target_h = max(1, int(round(h * scale)))
        resized = cv2.resize(img_rgb_u8, (target_w, target_h), interpolation=cv2.INTER_AREA)
    else:
        resized = img_rgb_u8

    if resized.ndim == 3 and resized.shape[2] == 3:
        bgr = cv2.cvtColor(resized, cv2.COLOR_RGB2BGR)
    else:
        bgr = resized

    ok, webp_buffer = cv2.imencode(".webp", bgr, [cv2.IMWRITE_WEBP_QUALITY, quality])
    if not ok:
        return None, None
    raw = webp_buffer.tobytes()
    b64 = f"data:image/webp;base64,{base64.b64encode(raw).decode('ascii')}"
    return raw, b64


# =====================================================================
# ASTROPHOTOGRAPHY SESSION STATE & ENGINE
# =====================================================================


class AstrophotographySession:
    """Encapsulates active field stacking session, neural grading, quality gates, and telemetry."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self.stacker = WelfordStacker(sigma_clip=2.5, min_samples_for_clip=3)
        self.fwhm_tracker = RollingFWHMTracker(maxlen=5, blur_threshold_ratio=0.25)
        self.ref_frame: Optional[np.ndarray] = None
        self.ref_anchor: Optional[ReferenceAnchor] = None
        self.ref_raw_rgb: Optional[np.ndarray] = None
        self.baseline_fwhm: Optional[float] = None
        self.baseline_sigma: Optional[float] = None

        self.total_exp_seconds: float = 0.0
        self.last_fwhm: float = 0.0
        self.last_quality_score: float = 0.0
        self.last_compute_ms: float = 0.0
        self.last_clipped_pixels: int = 0
        self.rejected_frames: int = 0
        self.last_zone_fwhm: List[List[float]] = [[0.0, 0.0, 0.0] for _ in range(3)]
        self.last_histogram: Dict[str, List[int]] = {"r": [], "g": [], "b": []}
        self.last_alert_message: Optional[str] = None
        self.last_preview_webp_b64: Optional[str] = None
        self.last_preview_webp_bytes: Optional[bytes] = None
        self.last_processed_linear: Optional[np.ndarray] = None
        self.last_frame_name: Optional[str] = None

        self.render_settings: Dict[str, Any] = dict(DEFAULT_RENDER_SETTINGS)
        self.subframe_ledger: List[Dict[str, Any]] = []

    def reset(self) -> None:
        """Resets the live stacker and telemetry while preserving user render settings."""
        with self._lock:
            self.stacker.reset()
            self.fwhm_tracker = RollingFWHMTracker(maxlen=5, blur_threshold_ratio=0.25)
            self.ref_frame = None
            self.ref_anchor = None
            self.ref_raw_rgb = None
            self.baseline_fwhm = None
            self.baseline_sigma = None
            self.total_exp_seconds = 0.0
            self.last_fwhm = 0.0
            self.last_quality_score = 0.0
            self.last_compute_ms = 0.0
            self.last_clipped_pixels = 0
            self.rejected_frames = 0
            self.last_zone_fwhm = [[0.0, 0.0, 0.0] for _ in range(3)]
            self.last_histogram = {"r": [], "g": [], "b": []}
            self.last_alert_message = None
            self.last_preview_webp_b64 = None
            self.last_preview_webp_bytes = None
            self.last_processed_linear = None
            self.last_frame_name = None
            self.subframe_ledger = []

    def build_telemetry_dict(self) -> Dict[str, Any]:
        """Constructs complete telemetry payload for API and WebSocket."""
        stack_count = self.stacker.total_frames_processed
        snr_gain = round(math.sqrt(max(1, stack_count)), 2)
        return {
            "stackCount": stack_count,
            "totalExp": round(self.total_exp_seconds, 1),
            "fwhm": self.last_fwhm,
            "snrGain": snr_gain,
            "qualityScore": self.last_quality_score,
            "neuralProvider": neural_engine.provider_name,
            "computeMs": self.last_compute_ms,
            "rejectedFrames": self.rejected_frames,
            "clippedPixels": self.last_clipped_pixels,
            "ramMb": round(self.stacker.get_memory_usage_mb(), 2),
            "zoneFwhm": self.last_zone_fwhm,
            "histogram": self.last_histogram,
            "renderSettings": dict(self.render_settings),
            "subframes": list(self.subframe_ledger[-30:]),
            "alertMessage": self.last_alert_message,
            "intervalometerRunning": intervalometer.is_running,
            "license": license_manager.status.to_dict(),
        }

    def _apply_stretch(self, linear_img: np.ndarray) -> np.ndarray:
        """Applies user-configured display transfer curve (Arcsinh, MTF, or Linear)."""
        if not self.render_settings.get("revealDeepSky", True):
            return (np.clip(linear_img, 0.0, 1.0) * 255.0).astype(np.uint8)

        mode = str(self.render_settings.get("stretchMode", "asinh")).lower()
        target_bg = float(np.clip(self.render_settings.get("targetBg", 0.22), 0.05, 0.6))
        asinh_beta = float(np.clip(self.render_settings.get("asinhBeta", 65.0), 1.0, 500.0))

        if mode == "linear":
            return (np.clip(linear_img, 0.0, 1.0) * 255.0).astype(np.uint8)
        if mode == "mtf":
            return auto_stretch(linear_img, target_bg=target_bg, preserve_saturation=False)
        return auto_stretch(
            linear_img,
            target_bg=target_bg,
            preserve_saturation=(linear_img.ndim == 3),
            asinh_factor=asinh_beta,
        )

    def render_master_preview(self) -> Dict[str, Any]:
        """Non-destructively processes current linear master stack using render_settings."""
        with self._lock:
            if self.stacker.mean is None or self.stacker.total_frames_processed == 0:
                raise ValueError("No stacked frames available to render.")

            t0 = time.perf_counter()
            work = self.stacker.get_result()
            cfg = self.render_settings
            stack_count = self.stacker.total_frames_processed

            if cfg.get("clearCityGlow", True):
                grad_order = int(np.clip(cfg.get("gradientOrder", 2), 1, 4))
                work = remove_background_gradient(work, order=grad_order)

            if cfg.get("chromaticAlign", True) and stack_count >= 2 and work.ndim == 3:
                work = align_chromatic_channels(work)

            if cfg.get("scnrGreen", True) and work.ndim == 3:
                work = apply_scnr_color_balance(work, amount=0.65)

            if cfg.get("neuralDenoise", True):
                strength = float(np.clip(cfg.get("denoiseStrength", 0.55), 0.0, 1.5))
                work = neural_engine.denoise(work, strength=strength)

            if cfg.get("deconvolveStars", False):
                iters = int(np.clip(cfg.get("deconvIterations", 4), 1, 12))
                work = deconvolve_stars_rl(work, iterations=iters)

            self.last_processed_linear = work.astype(np.float32, copy=True)

            stretched = self._apply_stretch(work)
            self.last_histogram = _compute_rgb_histogram(stretched)

            webp_bytes, webp_b64 = _encode_webp_rgb(stretched, quality=88)
            self.last_preview_webp_bytes = webp_bytes
            self.last_preview_webp_b64 = webp_b64
            self.last_compute_ms = round((time.perf_counter() - t0) * 1000.0, 2)

            return {
                "preview": self.last_preview_webp_b64,
                "telemetry": self.build_telemetry_dict(),
            }

    def render_reference_webp(self) -> bytes:
        """Renders single-sub reference frame (#1) with current stretch (no stacking/neural denoise)."""
        with self._lock:
            if self.ref_raw_rgb is None:
                raise ValueError("No reference frame captured yet.")
            stretched = self._apply_stretch(self.ref_raw_rgb)
            raw, _ = _encode_webp_rgb(stretched, quality=85)
            if raw is None:
                raise RuntimeError("Failed to encode reference WebP preview.")
            return raw

    def update_render_settings(self, updates: Dict[str, Any]) -> Dict[str, Any]:
        """Updates non-destructive neural/stretch settings and re-renders master preview if frames exist."""
        with self._lock:
            for key in DEFAULT_RENDER_SETTINGS:
                if key in updates and updates[key] is not None:
                    self.render_settings[key] = updates[key]

            if self.stacker.mean is not None and self.stacker.total_frames_processed > 0:
                return self.render_master_preview()

            return {
                "preview": self.last_preview_webp_b64,
                "telemetry": self.build_telemetry_dict(),
            }

    def _record_ledger(self, entry: Dict[str, Any]) -> None:
        self.subframe_ledger.append(entry)
        if len(self.subframe_ledger) > 200:
            self.subframe_ledger = self.subframe_ledger[-200:]

    def process_sub_exposure(
        self,
        image_bytes: Any,
        filename: str = "frame.jpg",
        sub_exp_seconds: float = 30.0,
    ) -> Dict[str, Any]:
        """Ingests sub-exposure through universal loader, gates, alignment, West-Welford stack, and neural grading."""
        with self._lock:
            t_start = time.perf_counter()

            # 0. Offline Cryptographic License Frame Limit Check
            max_allowed = license_manager.get_max_frames()
            if max_allowed is not None and self.stacker.total_frames_processed >= max_allowed:
                alert_msg = f"TRIAL_LIMIT: Free tier limited to {max_allowed} frames. Activate offline license for unlimited stacking."
                self.last_alert_message = alert_msg
                logger.warning("Frame %s rejected: session reached free tier limit of %d frames.", filename, max_allowed)
                return {
                    "accepted": False,
                    "reason": "license_limit_reached",
                    "details": alert_msg,
                    "telemetry": self.build_telemetry_dict(),
                    "license": license_manager.status.to_dict(),
                }

            # 1. Universal format decoding -> (H, W, 3) float32 in [0.0, 1.0]
            if isinstance(image_bytes, np.ndarray):
                frame = image_bytes.astype(np.float32)
                if frame.max() > 1.0:
                    frame /= 255.0
            else:
                frame = load_universal_frame(image_bytes)

            # Linear luminance grayscale for star gates, streaks, and alignment
            if frame.ndim == 3 and frame.shape[2] >= 3:
                gray = (0.2126 * frame[:, :, 0] + 0.7152 * frame[:, :, 1] + 0.0722 * frame[:, :, 2]).astype(np.float32)
            elif frame.ndim == 3:
                gray = frame[:, :, 0].astype(np.float32)
            else:
                gray = frame.astype(np.float32)

            # 2. Quality Gate: Star Eccentricity
            gate_res = check_star_eccentricity(gray, max_eccentricity=0.60)
            if not gate_res.passed:
                self.rejected_frames += 1
                self.last_alert_message = f"Frame skipped ({filename}): wind jitter / smeared stars (e={gate_res.value:.2f})"
                self._record_ledger({
                    "index": len(self.subframe_ledger) + 1,
                    "filename": filename,
                    "status": "rejected",
                    "reason": "eccentricity_rejected",
                    "eccentricity": round(float(gate_res.value), 3),
                    "fwhm": 0.0,
                    "score": 0.0,
                    "weight": 0.0,
                    "drift": [0.0, 0.0],
                    "clippedPixels": 0,
                    "satellitePixels": 0,
                    "computeMs": round((time.perf_counter() - t_start) * 1000.0, 1),
                })
                logger.warning("Frame %s rejected by eccentricity gate: %s", filename, gate_res.details)
                return {
                    "accepted": False,
                    "reason": "eccentricity_rejected",
                    "eccentricity": gate_res.value,
                    "details": gate_res.details,
                    "telemetry": self.build_telemetry_dict(),
                }

            # 3. Quality Gate: True Multi-Star Field FWHM & Blur Tracker
            current_fwhm, fwhm_details = measure_field_fwhm(gray)
            is_blur, _, blur_msg = self.fwhm_tracker.add_measurement(current_fwhm)
            self.last_fwhm = round(current_fwhm, 2)
            self.last_zone_fwhm = fwhm_details.get("zone_grid_3x3", self.last_zone_fwhm)
            self.last_alert_message = blur_msg if is_blur else None

            # 4. Satellite Streak Detection
            streak_mask = detect_satellite_streaks(gray, min_line_length=150, dilation_px=5)
            sat_pixels = int(np.sum(streak_mask))

            # 5. Cached Astrometric Star Alignment
            footprint: Optional[np.ndarray] = None
            drift_dx, drift_dy = 0.0, 0.0
            if self.ref_frame is None or self.ref_anchor is None:
                self.ref_frame = gray.copy()
                self.ref_raw_rgb = frame.copy()
                self.ref_anchor = build_reference_anchor(gray)
                self.baseline_fwhm = current_fwhm if current_fwhm > 0 else 2.2
                aligned_frame = frame
            else:
                try:
                    aligned_frame, H, footprint = align_frame(
                        self.ref_anchor,
                        frame,
                        return_homography=True,
                        return_footprint=True,
                    )
                    drift_dx = float(H[0, 2])
                    drift_dy = float(H[1, 2])
                except FrameRejectedError as e:
                    self.rejected_frames += 1
                    self.last_alert_message = str(e)
                    self._record_ledger({
                        "index": len(self.subframe_ledger) + 1,
                        "filename": filename,
                        "status": "rejected",
                        "reason": "alignment_rejected",
                        "eccentricity": round(float(gate_res.value), 3),
                        "fwhm": round(current_fwhm, 2),
                        "score": 0.0,
                        "weight": 0.0,
                        "drift": [0.0, 0.0],
                        "clippedPixels": 0,
                        "satellitePixels": sat_pixels,
                        "computeMs": round((time.perf_counter() - t_start) * 1000.0, 1),
                    })
                    logger.warning("Frame %s rejected by alignment gate: %s", filename, e)
                    return {
                        "accepted": False,
                        "reason": "alignment_rejected",
                        "details": str(e),
                        "telemetry": self.build_telemetry_dict(),
                    }

            # 6. Photometric Quality Scoring & Weighted West-Welford Stacking
            star_count = int(fwhm_details.get("star_count") or count_stars(gray))
            ref_stars = self.ref_anchor.n_stars if self.ref_anchor is not None else max(1, star_count)
            quality_info = compute_subframe_quality(
                gray=gray,
                fwhm=current_fwhm,
                eccentricity=float(gate_res.value),
                star_count=star_count,
                ref_star_count=ref_stars,
                baseline_fwhm=self.baseline_fwhm,
                baseline_sigma=self.baseline_sigma,
            )
            if self.baseline_sigma is None:
                self.baseline_sigma = float(quality_info["sky_sigma"])

            self.last_quality_score = float(quality_info["quality_score"])
            self.stacker.add_frame(
                aligned_frame,
                mask=streak_mask,
                weight=float(quality_info["weight"]),
                footprint=footprint,
            )
            self.total_exp_seconds += sub_exp_seconds
            self.last_frame_name = filename
            self.last_clipped_pixels = self.stacker.last_clipped_pixels

            # 7-9. Render Non-Destructive Neural Preview & Histogram
            self.render_master_preview()
            total_ms = round((time.perf_counter() - t_start) * 1000.0, 1)
            self.last_compute_ms = total_ms

            self._record_ledger({
                "index": len(self.subframe_ledger) + 1,
                "filename": filename,
                "status": "accepted",
                "reason": None,
                "eccentricity": round(float(gate_res.value), 3),
                "fwhm": round(current_fwhm, 2),
                "score": float(quality_info["quality_score"]),
                "weight": round(float(quality_info["weight"]), 2),
                "drift": [round(drift_dx, 2), round(drift_dy, 2)],
                "clippedPixels": self.stacker.last_clipped_pixels,
                "satellitePixels": sat_pixels,
                "computeMs": total_ms,
            })

            return {
                "accepted": True,
                "telemetry": self.build_telemetry_dict(),
                "preview": self.last_preview_webp_b64,
                "filename": filename,
            }

    process_frame = process_sub_exposure


session = AstrophotographySession()


# =====================================================================
# CAMERA INTERVALOMETER INTEGRATION
# =====================================================================


def _schedule_ws_broadcast(payload: Dict[str, Any], raw_bytes: Optional[bytes]) -> None:
    """Thread-safe WebSocket broadcast routing through FastAPI's primary event loop."""
    if main_event_loop is not None and main_event_loop.is_running():
        try:
            asyncio.run_coroutine_threadsafe(ws_manager.broadcast_json(payload), main_event_loop)
            if raw_bytes:
                asyncio.run_coroutine_threadsafe(ws_manager.broadcast_bytes(raw_bytes), main_event_loop)
        except Exception as err:
            logger.debug("Skipped thread-safe WebSocket broadcast: %s", err)
        return

    try:
        loop = asyncio.get_running_loop()
        loop.create_task(ws_manager.broadcast_json(payload))
        if raw_bytes:
            loop.create_task(ws_manager.broadcast_bytes(raw_bytes))
    except RuntimeError:
        logger.debug("No running event loop available for WebSocket broadcast.")


def _on_intervalometer_finished() -> None:
    """Broadcasts final telemetry state when intervalometer stops or finishes."""
    try:
        payload = {
            "type": "telemetry",
            **session.build_telemetry_dict(),
            "intervalometerRunning": False,
            "preview": session.last_preview_webp_b64,
        }
        _schedule_ws_broadcast(payload, None)
    except Exception as err:
        logger.debug("Error broadcasting sequence completion: %s", err)


def _on_intervalometer_frame_captured(data: bytes, filename: str, exposure_seconds: float) -> None:
    """Callback receiving camera frames from intervalometer, feeding stacker and broadcasting."""
    logger.info("Intervalometer captured frame: %s (%.1fs)", filename, exposure_seconds)
    try:
        result = session.process_sub_exposure(data, filename=filename, sub_exp_seconds=exposure_seconds)
        if result.get("accepted"):
            payload = {
                "type": "telemetry",
                **result["telemetry"],
                "preview": result.get("preview"),
            }
            _schedule_ws_broadcast(payload, session.last_preview_webp_bytes)
        else:
            if result.get("reason") == "license_limit_reached":
                intervalometer._stop_event.set()
            payload = {
                "type": "telemetry",
                **session.build_telemetry_dict(),
                "preview": session.last_preview_webp_b64,
            }
            _schedule_ws_broadcast(payload, None)
    except Exception as err:
        logger.error("Error processing intervalometer frame %s: %s", filename, err, exc_info=True)


intervalometer = CameraIntervalometer(
    on_frame_captured=_on_intervalometer_frame_captured,
    simulate=False,
    on_sequence_finished=_on_intervalometer_finished,
)


# =====================================================================
# ZERO-CONFIG mDNS & APPLICATION LIFESPAN
# =====================================================================


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Manages application startup and shutdown hooks, including mDNS broadcast."""
    global main_event_loop
    main_event_loop = asyncio.get_running_loop()

    zeroconf_instance = None
    service_info = None

    def _start_mdns():
        nonlocal zeroconf_instance, service_info
        try:
            from zeroconf import IPVersion, ServiceInfo, Zeroconf

            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.settimeout(0.5)
            try:
                s.connect(("8.8.8.8", 80))
                local_ip = s.getsockname()[0]
            except Exception:
                local_ip = "127.0.0.1"
            finally:
                s.close()

            zeroconf_instance = Zeroconf(ip_version=IPVersion.V4Only)
            service_info = ServiceInfo(
                type_="_http._tcp.local.",
                name="astrolink._http._tcp.local.",
                addresses=[socket.inet_aton(local_ip)],
                port=8080,
                server="astrolink.local.",
                properties={"path": "/"},
            )
            zeroconf_instance.register_service(service_info)
            logger.info("Zero-Config mDNS broadcast active: astrolink.local:8080 on %s", local_ip)
        except Exception as e:
            logger.warning("Zero-Config mDNS registration not available or skipped: %s", e)

    threading.Thread(target=_start_mdns, daemon=True, name="mDNS-Broadcast").start()

    def on_tether_frame(frame: CapturedFrame) -> None:
        logger.info("Hardware tether triggered frame ingestion: %s", frame.filename)
        _on_intervalometer_frame_captured(frame.data, frame.filename, 30.0)

    tether_daemon = GPhotoTetherDaemon(on_frame_callback=on_tether_frame, simulate=True)
    tether_daemon.start()

    yield

    intervalometer.stop_sequence()
    tether_daemon.stop()
    main_event_loop = None

    if zeroconf_instance and service_info:
        try:
            zeroconf_instance.unregister_service(service_info)
            zeroconf_instance.close()
            logger.info("Zero-Config mDNS unregistered cleanly.")
        except Exception as e:
            logger.debug("Error during mDNS teardown: %s", e)


app = FastAPI(
    title="Astrolink Smart Field Controller",
    description="Hardware-accelerated neural astrophotography stacking, camera tethering, and live telemetry.",
    version="3.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# =====================================================================
# 1. CAPTIVE PORTAL BYPASS (CRITICAL FOR MOBILE HOTSPOT)
# =====================================================================


@app.get("/hotspot-detect.html", status_code=status.HTTP_204_NO_CONTENT)
@app.head("/hotspot-detect.html", status_code=status.HTTP_204_NO_CONTENT)
async def captive_apple():
    """Captive portal bypass route for Apple iOS / macOS devices."""
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@app.get("/canonical.html", status_code=status.HTTP_204_NO_CONTENT)
@app.head("/canonical.html", status_code=status.HTTP_204_NO_CONTENT)
async def captive_android():
    """Captive portal bypass route for Android devices."""
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@app.get("/generate_204", status_code=status.HTTP_204_NO_CONTENT)
@app.head("/generate_204", status_code=status.HTTP_204_NO_CONTENT)
async def captive_google():
    """Captive portal bypass route for Google connectivity probes."""
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@app.get("/ncsi.txt", status_code=status.HTTP_204_NO_CONTENT)
@app.head("/ncsi.txt", status_code=status.HTTP_204_NO_CONTENT)
async def captive_windows():
    """Captive portal bypass route for Windows NCSI probes."""
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# =====================================================================
# 2. NETWORK TRANSPORT, NEURAL GRADING & INSPECTION API
# =====================================================================


@app.post("/api/upload")
async def upload_frame(file: UploadFile = File(...)):
    """Ingests multipart sub-exposures through universal decoding into West-Welford Stacker."""
    try:
        data = await file.read()
        filename = file.filename or "sub_exposure.jpg"

        result = session.process_sub_exposure(data, filename=filename)

        if not result.get("accepted"):
            return JSONResponse(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                content={
                    "status": "rejected",
                    "reason": result.get("reason"),
                    "details": result.get("details"),
                    "telemetry": result.get("telemetry"),
                },
            )

        telemetry = result["telemetry"]
        preview = result["preview"]

        ws_payload = {
            "type": "telemetry",
            **telemetry,
            "preview": preview,
        }
        await ws_manager.broadcast_json(ws_payload)

        if session.last_preview_webp_bytes:
            await ws_manager.broadcast_bytes(session.last_preview_webp_bytes)

        return {
            "status": "success",
            "telemetry": telemetry,
            "preview": preview,
        }

    except Exception as e:
        logger.error("Failed to ingest frame: %s", e, exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Frame ingestion failed: {str(e)}",
        )


@app.post("/api/reprocess")
async def reprocess_master_stack(payload: Dict[str, Any]):
    """Updates neural/stretch pipeline settings and re-renders master preview non-destructively."""
    try:
        rendered = session.update_render_settings(payload)
        telemetry = rendered["telemetry"]
        preview = rendered["preview"]

        if session.stacker.total_frames_processed > 0:
            await ws_manager.broadcast_json({
                "type": "telemetry",
                **telemetry,
                "preview": preview,
            })
            if session.last_preview_webp_bytes:
                await ws_manager.broadcast_bytes(session.last_preview_webp_bytes)

        return {
            "status": "updated",
            "telemetry": telemetry,
            "preview": preview,
        }
    except Exception as e:
        logger.error("Reprocessing failed: %s", e, exc_info=True)
        raise HTTPException(status_code=500, detail=f"Reprocessing failed: {str(e)}")


@app.get("/api/preview/reference")
async def get_reference_preview():
    """Returns WebP preview of Frame #1 (single unstacked exposure) for Before/After comparison."""
    if session.ref_raw_rgb is None:
        raise HTTPException(status_code=404, detail="No reference sub-exposure available yet.")
    try:
        webp_bytes = session.render_reference_webp()
        return Response(content=webp_bytes, media_type="image/webp")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to render reference preview: {str(e)}")


@app.get("/api/inspect/star")
async def inspect_star_endpoint(
    x: int = Query(..., ge=0),
    y: int = Query(..., ge=0),
):
    """Inspects sub-pixel star PSF profile (FWHM, HFR, eccentricity, radial flux) on master stack."""
    source = session.last_processed_linear if session.last_processed_linear is not None else session.stacker.mean
    if source is None:
        raise HTTPException(status_code=404, detail="No stacked image loaded for PSF inspection.")
    return inspect_star_at(source, x=x, y=y, radius=15)


@app.post("/api/simulate/burst")
async def start_simulation_burst(payload: Optional[Dict[str, Any]] = None):
    """Triggers a fast background deep-sky simulation burst streaming live frames via WebSocket."""
    cfg = payload or {}
    target = str(cfg.get("target", "orion")).lower()
    if target not in ("orion", "andromeda", "cygnus"):
        target = "orion"
    frame_count = int(np.clip(int(cfg.get("frame_count", 8)), 1, 30))
    reset_first = bool(cfg.get("reset_first", True))

    intervalometer.stop_sequence()
    if reset_first:
        session.reset()
        await ws_manager.broadcast_json({
            "type": "telemetry",
            **session.build_telemetry_dict(),
            "preview": None,
        })

    started = intervalometer.start_sequence(
        exposure_seconds=15.0,
        frame_count=frame_count,
        delay_seconds=0.35,
        fast_sim=True,
        target=target,
    )
    if not started:
        raise HTTPException(status_code=409, detail="Sequence already active.")

    return {
        "status": "simulation_started",
        "target": target,
        "frame_count": frame_count,
    }


@app.get("/api/export")
async def export_master_stack(
    format: str = Query("tiff", pattern="^(tiff|fits|png)$"),
    processed: bool = Query(False),
):
    """Exports master stack as 16-bit TIFF (default), 32-bit float FITS, or 8-bit PNG."""
    if session.stacker.mean is None or session.stacker.total_frames_processed == 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No astronomical sub-exposures have been stacked yet.",
        )

    try:
        linear_img = (
            session.last_processed_linear.copy()
            if (processed and session.last_processed_linear is not None)
            else session.stacker.get_result()
        )
        stack_count = session.stacker.total_frames_processed

        if format == "fits":
            from astropy.io import fits

            # FITS scientific orientation: flip back vertically and store (C, H, W) float32
            flipped = np.flipud(linear_img).astype(np.float32)
            fits_data = np.transpose(flipped, (2, 0, 1)) if flipped.ndim == 3 else flipped
            hdu = fits.PrimaryHDU(fits_data)
            hdu.header["STACKCNT"] = (stack_count, "Stacked sub-exposures")
            hdu.header["EXPTIME"] = (round(session.total_exp_seconds, 2), "Total integration (s)")
            hdu.header["FWHM"] = (round(session.last_fwhm, 3), "Median stellar FWHM (px)")
            hdu.header["NEURAL"] = (neural_engine.provider_name, "AstroNet accelerator")
            buf = io.BytesIO()
            hdu.writeto(buf)
            return Response(
                content=buf.getvalue(),
                media_type="application/fits",
                headers={
                    "Content-Disposition": "attachment; filename=master_stack_32bit.fits",
                    "X-Stack-Count": str(stack_count),
                },
            )

        if format == "png":
            stretched_u8 = session._apply_stretch(linear_img)
            bgr_u8 = cv2.cvtColor(stretched_u8, cv2.COLOR_RGB2BGR) if stretched_u8.ndim == 3 else stretched_u8
            ok, encoded = cv2.imencode(".png", bgr_u8)
            if not ok:
                raise RuntimeError("PNG encoding failed.")
            return Response(
                content=encoded.tobytes(),
                media_type="image/png",
                headers={
                    "Content-Disposition": "attachment; filename=master_stack_preview.png",
                    "X-Stack-Count": str(stack_count),
                },
            )

        import tifffile

        img_u16 = np.clip(linear_img * 65535.0, 0, 65535).astype(np.uint16)
        buffer = io.BytesIO()
        tifffile.imwrite(buffer, img_u16, compression=None)
        buffer.seek(0)
        return Response(
            content=buffer.getvalue(),
            media_type="image/tiff",
            headers={
                "Content-Disposition": "attachment; filename=master_stack_16bit.tiff",
                "X-Stack-Count": str(stack_count),
            },
        )
    except Exception as e:
        logger.error("Exporting stack failed: %s", e)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to generate master stack export: {str(e)}",
        )


@app.websocket("/ws")
async def websocket_telemetry(websocket: WebSocket):
    """Streams real-time telemetry/previews and executes camera & neural pipeline commands."""
    await ws_manager.connect(websocket)

    init_payload = {
        "type": "telemetry",
        **session.build_telemetry_dict(),
        "preview": session.last_preview_webp_b64,
    }
    await websocket.send_json(init_payload)

    try:
        while True:
            text = await websocket.receive_text()
            cmd_data: Dict[str, Any] = {}
            command = text.strip()

            try:
                cmd_data = json.loads(text)
                if isinstance(cmd_data, dict):
                    command = cmd_data.get("command") or cmd_data.get("action") or command
            except (json.JSONDecodeError, AttributeError):
                logger.debug("Received non-JSON WebSocket frame: %s", command[:40])

            if command == "START_SEQUENCE":
                exposure_seconds = float(cmd_data.get("exposure_seconds", 30.0))
                frame_count = int(cmd_data.get("frame_count", 10))
                delay_seconds = float(cmd_data.get("delay_seconds", 2.0))
                iso = cmd_data.get("iso", None)
                bulb_mode = bool(cmd_data.get("bulb_mode", False))
                fast_sim = bool(cmd_data.get("fast_sim", False))
                target = str(cmd_data.get("target", "orion"))

                started = intervalometer.start_sequence(
                    exposure_seconds=exposure_seconds,
                    frame_count=frame_count,
                    delay_seconds=delay_seconds,
                    iso=iso,
                    bulb_mode=bulb_mode,
                    fast_sim=fast_sim,
                    target=target,
                )
                await websocket.send_json({
                    "type": "command_response",
                    "command": "START_SEQUENCE",
                    "success": started,
                    "running": intervalometer.is_running,
                })

            elif command == "START_SIMULATION":
                target = str(cmd_data.get("target", "orion"))
                frame_count = int(np.clip(int(cmd_data.get("frame_count", 8)), 1, 30))
                intervalometer.stop_sequence()
                if bool(cmd_data.get("reset_first", True)):
                    session.reset()
                started = intervalometer.start_sequence(
                    exposure_seconds=15.0,
                    frame_count=frame_count,
                    delay_seconds=0.35,
                    fast_sim=True,
                    target=target,
                )
                await ws_manager.broadcast_json({
                    "type": "telemetry",
                    **session.build_telemetry_dict(),
                    "intervalometerRunning": started,
                    "preview": session.last_preview_webp_b64,
                })
                await websocket.send_json({
                    "type": "command_response",
                    "command": "START_SIMULATION",
                    "success": started,
                    "running": intervalometer.is_running,
                })

            elif command == "STOP_SEQUENCE":
                intervalometer.stop_sequence()
                await ws_manager.broadcast_json({
                    "type": "telemetry",
                    **session.build_telemetry_dict(),
                    "intervalometerRunning": False,
                    "preview": session.last_preview_webp_b64,
                })
                await websocket.send_json({
                    "type": "command_response",
                    "command": "STOP_SEQUENCE",
                    "success": True,
                    "running": False,
                })

            elif command == "RESET_STACK":
                intervalometer.stop_sequence()
                session.reset()
                reset_payload = {
                    "type": "telemetry",
                    **session.build_telemetry_dict(),
                    "preview": None,
                }
                await ws_manager.broadcast_json(reset_payload)
                await websocket.send_json({
                    "type": "command_response",
                    "command": "RESET_STACK",
                    "success": True,
                })

            elif command == "UPDATE_PIPELINE":
                settings = cmd_data.get("settings") if isinstance(cmd_data.get("settings"), dict) else cmd_data
                rendered = session.update_render_settings(settings)
                await ws_manager.broadcast_json({
                    "type": "telemetry",
                    **rendered["telemetry"],
                    "preview": rendered["preview"],
                })
                if session.last_preview_webp_bytes:
                    await ws_manager.broadcast_bytes(session.last_preview_webp_bytes)

            elif command == "INSPECT_STAR":
                x = int(cmd_data.get("x", 0))
                y = int(cmd_data.get("y", 0))
                source = session.last_processed_linear if session.last_processed_linear is not None else session.stacker.mean
                if source is not None:
                    psf_data = inspect_star_at(source, x=x, y=y, radius=15)
                    await websocket.send_json({"type": "star_psf", "data": psf_data})

            elif command == "GET_REFERENCE_PREVIEW":
                if session.ref_raw_rgb is not None:
                    ref_webp = session.render_reference_webp()
                    b64_uri = f"data:image/webp;base64,{base64.b64encode(ref_webp).decode('ascii')}"
                    await websocket.send_json({"type": "reference_preview", "preview": b64_uri})

            elif command == "ping":
                await websocket.send_text("pong")

    except WebSocketDisconnect:
        ws_manager.disconnect(websocket)
    except Exception as e:
        logger.debug("WebSocket client error: %s", e)
        ws_manager.disconnect(websocket)


@app.get("/api/status")
async def get_status():
    """Returns general server, neural engine, and stacking state."""
    return {
        "status": "online",
        "activeClients": len(ws_manager.active_connections),
        **session.build_telemetry_dict(),
    }


@app.post("/api/reset")
async def reset_session():
    """Resets current stacking session."""
    intervalometer.stop_sequence()
    session.reset()
    payload = {
        "type": "telemetry",
        **session.build_telemetry_dict(),
        "preview": None,
    }
    await ws_manager.broadcast_json(payload)
    return {"status": "session_reset"}


@app.get("/api/license")
async def get_license_status():
    """Returns current offline cryptographic license status and limits."""
    return license_manager.status.to_dict()


@app.post("/api/license/activate")
async def activate_license(payload: Dict[str, Any]):
    """Activates an offline cryptographic license key."""
    key = payload.get("key") or payload.get("license_key") or ""
    if not key:
        raise HTTPException(status_code=400, detail="Missing license key in payload")

    lic_status = license_manager.activate_license(key, persist=True)
    if not lic_status.is_valid:
        raise HTTPException(
            status_code=400,
            detail=lic_status.error or "Invalid cryptographic license key",
        )

    session.last_alert_message = "License activated: Unlimited stacking unlocked."
    await ws_manager.broadcast_json({
        "type": "telemetry",
        **session.build_telemetry_dict(),
        "preview": session.last_preview_webp_b64,
    })

    return {
        "status": "activated",
        "license": lic_status.to_dict(),
    }


@app.post("/api/license/deactivate")
async def deactivate_license():
    """Deactivates active license and reverts to community trial mode."""
    license_manager.deactivate()
    return {
        "status": "deactivated",
        "license": license_manager.status.to_dict(),
    }


# ==========================================================================
# Camera & Hardware Direct Detection API
# ==========================================================================


@app.get("/api/camera/detect")
async def detect_connected_cameras():
    """Scans USB and local mounts across Windows, Linux, and macOS for cameras."""
    discovered = camera_detector.scan()
    return {
        "cameras": [c.to_dict() for c in discovered],
        "count": len(discovered),
        "platform": sys.platform,
        "gphoto_available": bool(shutil.which("gphoto2")),
        "recommendation": (
            "Ready for tethered capture."
            if discovered
            else "Connect camera via USB cable in Manual/Bulb mode, or insert camera SD card."
        ),
    }


@app.get("/api/camera/status")
async def get_camera_status():
    """Returns real-time status of intervalometer and camera tether connection."""
    return {
        "connected": intervalometer.is_connected,
        "running": intervalometer.is_running,
        "camera_mode": intervalometer.camera_mode,
        "current_frame": intervalometer.current_frame,
        "total_frames": intervalometer.total_frames,
        "last_error": intervalometer.last_error,
    }


# ==========================================================================
# Feedback Collection API (Jules Autonomous Bug Fixing with Screenshots)
# ==========================================================================


@app.post("/api/feedback")
async def submit_feedback(payload: Dict[str, Any]):
    """Submits user feedback with optional screenshot attachments for autonomous Jules triage."""
    message = payload.get("message", "").strip()
    if not message:
        raise HTTPException(status_code=400, detail="Feedback message cannot be empty")

    category = payload.get("category", "general")
    severity = payload.get("severity", "medium")
    device_info = payload.get("device_info")
    attachments = payload.get("attachments", [])

    stack_count = session.stacker.total_frames_processed
    telemetry_snapshot = {
        "stackCount": stack_count,
        "totalExp": round(session.total_exp_seconds, 1),
        "fwhm": session.last_fwhm,
        "snrGain": round(math.sqrt(max(1, stack_count)), 2),
        "alertMessage": session.last_alert_message,
        "intervalometerRunning": intervalometer.is_running,
        "neuralProvider": neural_engine.provider_name,
    }

    entry = feedback_manager.submit(
        category=category,
        message=message,
        severity=severity,
        device_info=device_info,
        telemetry_snapshot=telemetry_snapshot,
        attachments=attachments,
    )
    return {
        "status": "submitted",
        "feedback_id": entry.id,
        "attachments_count": len(entry.attachments),
        "attachments": entry.attachments,
    }


@app.get("/api/feedback/attachment/{filename}")
async def get_feedback_attachment(filename: str):
    """Safely serves an attached screenshot or diagnostic image."""
    path = feedback_manager.get_attachment_path(filename)
    if not path or not path.is_file():
        raise HTTPException(status_code=404, detail="Attachment not found")
    return FileResponse(path)


@app.get("/api/feedback")
async def get_feedback():
    """Returns all unresolved feedback entries and statistics."""
    return {
        "entries": feedback_manager.get_all(),
        "stats": feedback_manager.get_stats(),
    }


@app.get("/api/feedback/export")
async def export_feedback_for_jules():
    """Exports unresolved, pending feedback as formatted GitHub Issues for Jules."""
    return {"issues": feedback_manager.export_for_jules()}


@app.post("/api/feedback/track")
async def track_user_feedback(payload: Dict[str, Any]):
    """Returns status, GitHub issue links, and resolution notes for user-submitted ticket IDs."""
    ids = payload.get("ids", [])
    if not isinstance(ids, list):
        raise HTTPException(status_code=400, detail="Expected list of ticket IDs")
    entries = feedback_manager.get_by_ids(ids)
    return {"reports": entries, "stats": feedback_manager.get_stats()}


@app.post("/api/feedback/update")
async def update_feedback_status(payload: Dict[str, Any]):
    """Updates ticket status (e.g. when Jules triages or closes an issue)."""
    feedback_id = payload.get("id")
    new_status = payload.get("status")
    issue_number = payload.get("issue_number")
    issue_url = payload.get("issue_url")
    notes = payload.get("notes")
    if not feedback_id or not new_status:
        raise HTTPException(status_code=400, detail="Missing id or status")

    success = feedback_manager.update_triage_status(
        feedback_id=feedback_id,
        status=new_status,
        issue_number=issue_number,
        issue_url=issue_url,
        notes=notes,
    )
    return {"success": success}


@app.post("/api/feedback/clear")
async def clear_resolved_feedback():
    """Clears all resolved feedback entries."""
    cleared = feedback_manager.clear_resolved()
    return {"status": "cleared", "count": cleared}


def get_frontend_dist_dir() -> Optional[Path]:
    """Resolves the frontend dist directory in production bundle or dev server."""
    candidates = []
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        base_dir = Path(sys._MEIPASS)
        candidates.extend([
            base_dir / "frontend" / "dist",
            base_dir / "dist",
        ])
    else:
        candidates.extend([
            PROJECT_ROOT / "frontend" / "dist",
            PROJECT_ROOT / "dist",
            Path("frontend/dist").resolve(),
            Path("dist").resolve(),
        ])

    for candidate in candidates:
        if candidate.is_dir() and (candidate / "index.html").exists():
            return candidate
    return None


frontend_dist = get_frontend_dist_dir()
if frontend_dist:
    from fastapi.staticfiles import StaticFiles

    logger.info("Serving AstroLink production frontend from: %s", frontend_dist)
    app.mount("/", StaticFiles(directory=str(frontend_dist), html=True), name="frontend")
else:
    logger.warning("Frontend dist directory not found. Serving API and WebSocket only.")


def launch_desktop_app(host: str = "0.0.0.0", port: int = 8080, open_browser: bool = True) -> None:  # nosec B104
    """Starts Uvicorn server and automatically opens user's default browser."""
    import webbrowser
    import uvicorn

    def _open_browser():
        url = f"http://localhost:{port}"
        start = time.time()
        while time.time() - start < 10.0:
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                    time.sleep(0.3)
                    logger.info("AstroLink live at %s. Opening default browser...", url)
                    webbrowser.open(url)
                    return
            except (OSError, ConnectionRefusedError):
                time.sleep(0.2)
        webbrowser.open(url)

    if open_browser:
        threading.Thread(target=_open_browser, daemon=True).start()

    logger.info("Starting AstroLink desktop engine on http://%s:%d", host, port)
    uvicorn.run(app, host=host, port=port, log_level="info")


if __name__ == "__main__":
    launch_desktop_app()
