"""FastAPI server application for wireless astrophotography field operations.

Features:
1. Captive Portal Bypass (HTTP 204 for iOS, Android, Google, Windows).
2. Hardware-Accelerated Neural & Optical Pipeline:
   - Universal file ingestion (FITS, RAW, Linear DNG, TIFF, JPEG, PNG, WebP).
   - Cached astrometric triangle matching + ORB fallback (`ReferenceAnchor`) with Lanczos-4 warp.
   - Photometric quality-weighted West-Welford streaming stacker with footprint & satellite masking.
   - Multi-scale ONNX Runtime Starlet Wavelet Neural Engine (`AstroNet-Wavelet`).
   - SNR-damped Richardson-Lucy empirical PSF deconvolution, SCNR, and atmospheric dispersion align.
   - Real-time non-destructive reprocessing (`POST /api/reprocess`, `POST /api/auto-enhance`),
     calibration bank (`POST /api/calibration/upload`), star PSF inspector (`GET /api/inspect/star`),
     QR pairing (`POST /api/pair/create`), and ASCOM Alpaca / INDI probing (`POST /api/hardware/probe-network`).
3. Multi-Format Master Export (`GET /api/export` supporting 16-bit TIFF, 32-bit FITS, PNG, and JPEG).
4. Zero-Config mDNS, Phone Camera & Hardware Tethering Daemon integration.
"""

from __future__ import annotations

import asyncio
import base64
import io
import json
import logging
import math
import os
import secrets
import shutil
import socket
import sys
import tempfile
import threading
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union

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
from backend.app.hardware.network_devices import (
    get_alpaca_mount_status,
    probe_alpaca_server,
    probe_indi_server,
    slew_alpaca_mount,
)
from backend.app.hardware.tether import CapturedFrame, GPhotoTetherDaemon
from backend.app.licensing import license_manager
from backend.app.pipeline.alignment import (
    FrameRejectedError,
    ReferenceAnchor,
    align_frame,
    build_reference_anchor,
    count_stars,
)
from backend.app.pipeline.calibration import CalibrationBank
from backend.app.pipeline.editor import (
    apply_ghs_stretch,
    apply_photographic_grading,
    apply_star_reduction,
    apply_wavelet_clarity,
    compute_auto_enhance_recipe,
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
from backend.app.storage import (
    atomic_write_bytes,
    atomic_write_json,
    get_storage_root,
    safe_resolve,
    sanitize_filename,
    sanitize_target_name,
)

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
    "scnrAmount": 0.65,
    "chromaticAlign": False,
    "revealDeepSky": True,
    "stretchMode": "asinh",  # "asinh" | "mtf" | "ghs" | "linear"
    "targetBg": 0.22,
    "asinhBeta": 65.0,
    "ghsD": 3.5,
    "ghsB": 1.5,
    "ghsSp": 0.12,
    "ghsHp": 0.92,
    "exposure": 0.0,
    "contrast": 0.0,
    "highlights": 0.0,
    "shadows": 0.0,
    "blackPoint": 0.0,
    "temperature": 0.0,
    "tint": 0.0,
    "vibrance": 0.12,
    "saturation": 0.0,
    "starReduction": 0.0,
    "waveletSharpen": 0.0,
    "localClarity": 0.0,
    "palette": "natural",  # "natural" | "hoo" | "sho" | "foraxx"
    "gainR": 1.0,
    "gainG": 1.0,
    "gainB": 1.0,
    "toneCurve": [[0.0, 0.0], [1.0, 1.0]],
    "toneCurveR": [[0.0, 0.0], [1.0, 1.0]],
    "toneCurveG": [[0.0, 0.0], [1.0, 1.0]],
    "toneCurveB": [[0.0, 0.0], [1.0, 1.0]],
    "rotateQuarter": 0,
    "straightenDeg": 0.0,
    "flipH": False,
    "flipV": False,
    "cropRect": [0.0, 0.0, 1.0, 1.0],
}

_PAIR_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


class PairingManager:
    """Manages short cryptographic pairing codes for remote phones & camera agents."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self.sessions: Dict[str, Dict[str, Any]] = {}

    def _prune_expired(self) -> None:
        now = time.time()
        expired = [k for k, v in self.sessions.items() if now - v.get("createdAt", 0) > 14400]
        for k in expired:
            self.sessions.pop(k, None)

    def create_code(self, target_name: Optional[str] = None) -> Dict[str, Any]:
        with self._lock:
            self._prune_expired()
            code = "".join(secrets.choice(_PAIR_ALPHABET) for _ in range(6))
            self.sessions[code] = {
                "code": code,
                "createdAt": time.time(),
                "targetName": target_name or "",
                "devices": [],
            }
            return dict(self.sessions[code])

    def join_code(self, code: str, device_name: str, device_kind: str = "phone") -> Dict[str, Any]:
        clean = str(code or "").strip().upper()
        with self._lock:
            self._prune_expired()
            if clean not in self.sessions:
                raise ValueError("Pairing code not found or expired.")
            entry = self.sessions[clean]
            dev_name = str(device_name or "Remote Camera").strip()[:64]
            existing = next((d for d in entry["devices"] if d["name"] == dev_name), None)
            now = time.time()
            if existing:
                existing["lastSeen"] = now
                existing["kind"] = device_kind
            else:
                entry["devices"].append({
                    "name": dev_name,
                    "kind": str(device_kind or "phone")[:24],
                    "connectedAt": now,
                    "lastSeen": now,
                })
            return dict(entry)

    def record_upload(self, code: Optional[str], device_name: str) -> None:
        if not code:
            return
        clean = str(code).strip().upper()
        with self._lock:
            if clean in self.sessions:
                dev = next((d for d in self.sessions[clean]["devices"] if d["name"] == device_name), None)
                if dev:
                    dev["lastSeen"] = time.time()
                    dev["framesSent"] = int(dev.get("framesSent", 0)) + 1

    def get_status(self, code: Optional[str] = None) -> Dict[str, Any]:
        with self._lock:
            self._prune_expired()
            if code:
                clean = str(code).strip().upper()
                return dict(self.sessions.get(clean) or {"code": clean, "devices": [], "valid": False})
            latest = list(self.sessions.values())[-1] if self.sessions else None
            all_devices: List[Dict[str, Any]] = []
            for s in self.sessions.values():
                for d in s["devices"]:
                    all_devices.append({**d, "code": s["code"]})
            return {
                "activeCode": latest["code"] if latest else None,
                "devices": all_devices,
            }


pairing_manager = PairingManager()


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
    """Encapsulates active field stacking session, neural grading, quality gates, persistence, and telemetry."""

    def __init__(
        self,
        storage_root: Optional[Union[str, Path]] = None,
        autosave_enabled: Optional[bool] = None,
        checkpoint_interval: int = 5,
    ) -> None:
        self._lock = threading.RLock()
        self.storage_root: Path = get_storage_root(storage_root)
        env_autosave = os.environ.get("ASTROLINK_AUTOSAVE_ENABLED", "true").strip().lower()
        self.autosave_enabled: bool = (
            env_autosave not in ("0", "false", "no", "off")
            if autosave_enabled is None
            else bool(autosave_enabled)
        )
        self.checkpoint_interval: int = max(1, int(checkpoint_interval))
        self.session_dir: Optional[Path] = None
        self.last_checkpoint_info: Optional[Dict[str, Any]] = None

        self.stacker = WelfordStacker(sigma_clip=2.5, min_samples_for_clip=3)
        self.calibration = CalibrationBank(storage_dir=self.storage_root / "calibration")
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

        self.session_metadata: Dict[str, Any] = {
            "objectName": "",
            "raHours": None,
            "decDeg": None,
            "focalLengthMm": 200.0,
            "sensorName": "",
            "siteLat": None,
            "siteLon": None,
        }
        self.active_mount: Optional[Dict[str, Any]] = None

        self.render_settings: Dict[str, Any] = dict(DEFAULT_RENDER_SETTINGS)
        self.subframe_ledger: List[Dict[str, Any]] = []

    def configure_storage_root(self, storage_root: Union[str, Path], reload_calibration: bool = True) -> Path:
        """Reconfigures the local storage root directory for sessions and calibration masters."""
        with self._lock:
            self.storage_root = get_storage_root(storage_root)
            self.session_dir = None
            self.last_checkpoint_info = None
            self.calibration.set_storage_dir(self.storage_root / "calibration", reload=reload_calibration)
            return self.storage_root

    def reset(self) -> None:
        """Resets the live stacker and telemetry while preserving user render settings and calibration bank."""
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
            self.session_dir = None

    def _ensure_session_dir(self) -> Path:
        """Creates and caches a target-named session directory inside storage_root."""
        if self.session_dir is not None:
            self.session_dir.mkdir(parents=True, exist_ok=True)
            return self.session_dir
        target_slug = sanitize_target_name(self.session_metadata.get("objectName"), fallback="unnamed_target")
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
        folder_name = f"{target_slug}_{stamp}"
        resolved = safe_resolve(self.storage_root, "sessions", folder_name)
        resolved.mkdir(parents=True, exist_ok=True)
        self.session_dir = resolved
        return resolved

    def _build_master_fits_hdu(self, linear_img: np.ndarray) -> Any:
        """Builds a 32-bit float FITS PrimaryHDU with scientific observing metadata headers."""
        from astropy.io import fits

        stack_count = self.stacker.total_frames_processed
        meta = self.session_metadata
        # FITS scientific orientation: flip back vertically and store (C, H, W) float32
        flipped = np.flipud(linear_img).astype(np.float32, copy=False)
        fits_data = np.transpose(flipped, (2, 0, 1)) if flipped.ndim == 3 else flipped
        hdu = fits.PrimaryHDU(fits_data)
        hdu.header["STACKCNT"] = (stack_count, "Stacked sub-exposures")
        hdu.header["EXPTIME"] = (round(self.total_exp_seconds, 2), "Total integration (s)")
        hdu.header["FWHM"] = (round(self.last_fwhm, 3), "Median stellar FWHM (px)")
        hdu.header["NEURAL"] = (neural_engine.provider_name, "AstroNet accelerator")
        hdu.header["DATE-OBS"] = (datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "UTC export time")
        if meta.get("objectName"):
            hdu.header["OBJECT"] = (str(meta["objectName"])[:68], "Target designation")
        if meta.get("raHours") is not None:
            hdu.header["RA"] = (round(float(meta["raHours"]) * 15.0, 5), "Target RA (deg)")
        if meta.get("decDeg") is not None:
            hdu.header["DEC"] = (round(float(meta["decDeg"]), 5), "Target Dec (deg)")
        if meta.get("focalLengthMm"):
            hdu.header["FOCALLEN"] = (round(float(meta["focalLengthMm"]), 1), "Optics focal length (mm)")
        if meta.get("siteLat") is not None:
            hdu.header["SITELAT"] = (round(float(meta["siteLat"]), 5), "Site latitude (deg)")
        if meta.get("siteLon") is not None:
            hdu.header["SITELONG"] = (round(float(meta["siteLon"]), 5), "Site longitude (deg)")
        return hdu

    def _write_master_fits_atomic(self, target_path: Path, linear_img: np.ndarray) -> Path:
        """Atomically writes a 32-bit FITS master file to disk without leaving partial writes."""
        hdu = self._build_master_fits_hdu(linear_img)
        target_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path: Optional[Path] = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="wb",
                dir=str(target_path.parent),
                prefix=f".{target_path.name}.",
                suffix=".tmp",
                delete=False,
            ) as tmp_file:
                tmp_path = Path(tmp_file.name)
                hdu.writeto(tmp_file, overwrite=True)
                tmp_file.flush()
                os.fsync(tmp_file.fileno())
            os.replace(str(tmp_path), str(target_path))
            tmp_path = None
            return target_path
        finally:
            if tmp_path is not None and tmp_path.exists():
                try:
                    tmp_path.unlink()
                except OSError as exc:
                    logger.debug("Failed to clean up temporary FITS %s: %s", tmp_path, exc)

    def _save_accepted_subframe(self, image_bytes: Any, filename: str, frame_index: int) -> Optional[Path]:
        """Persists an accepted raw subframe into the target-named session subframes directory."""
        try:
            session_dir = self._ensure_session_dir()
            safe_name = sanitize_filename(filename, fallback="subframe.bin")
            if isinstance(image_bytes, (bytes, bytearray)):
                raw_payload = bytes(image_bytes)
                out_name = f"{frame_index:04d}_{safe_name}"
            elif isinstance(image_bytes, np.ndarray):
                import tifffile

                arr = image_bytes.astype(np.float32, copy=False)
                if arr.max() > 1.0:
                    arr = np.clip(arr / 255.0, 0.0, 1.0)
                buf = io.BytesIO()
                tifffile.imwrite(buf, np.clip(arr * 65535.0, 0, 65535).astype(np.uint16), compression=None)
                raw_payload = buf.getvalue()
                stem = Path(safe_name).stem or "subframe"
                out_name = f"{frame_index:04d}_{stem}.tiff"
            else:
                return None

            target = safe_resolve(session_dir, "subframes", out_name)
            return atomic_write_bytes(target, raw_payload)
        except Exception as exc:
            logger.warning("Auto-save raw subframe failed for %s: %s", filename, exc)
            return None

    def save_checkpoint(self, force: bool = False) -> Optional[Dict[str, Any]]:
        """Writes an atomic Welford checkpoint, target-named 32-bit FITS master, and metadata index."""
        with self._lock:
            if self.stacker.mean is None or self.stacker.total_frames_processed <= 0:
                return None
            if not force and not self.autosave_enabled:
                return None

            session_dir = self._ensure_session_dir()
            target_slug = sanitize_target_name(self.session_metadata.get("objectName"), fallback="unnamed_target")
            stacker_path = safe_resolve(session_dir, "checkpoint.npz")
            fits_name = f"{target_slug}_master_32bit.fits"
            fits_path = safe_resolve(session_dir, fits_name)
            meta_path = safe_resolve(session_dir, "checkpoint_meta.json")
            latest_index_path = safe_resolve(self.storage_root, "latest_checkpoint.json")

            # Write directly from self.stacker.mean without duplicating full-res arrays
            self.stacker.save_checkpoint(stacker_path)
            self._write_master_fits_atomic(fits_path, self.stacker.mean)

            saved_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            rel_session_dir = str(session_dir.relative_to(self.storage_root))
            rel_stacker_file = str(stacker_path.relative_to(self.storage_root))
            rel_fits_file = str(fits_path.relative_to(self.storage_root))

            checkpoint_meta: Dict[str, Any] = {
                "savedAt": saved_at,
                "targetName": self.session_metadata.get("objectName") or target_slug,
                "targetSlug": target_slug,
                "sessionDir": rel_session_dir,
                "stackerFile": rel_stacker_file,
                "masterFitsFile": rel_fits_file,
                "masterFitsName": fits_name,
                "stackCount": self.stacker.total_frames_processed,
                "totalExp": round(self.total_exp_seconds, 2),
                "lastFwhm": self.last_fwhm,
                "lastQualityScore": self.last_quality_score,
                "rejectedFrames": self.rejected_frames,
                "lastClippedPixels": self.last_clipped_pixels,
                "baselineFwhm": self.baseline_fwhm,
                "baselineSigma": self.baseline_sigma,
                "lastZoneFwhm": self.last_zone_fwhm,
                "lastFrameName": self.last_frame_name,
                "sessionMetadata": dict(self.session_metadata),
                "renderSettings": dict(self.render_settings),
                "subframeLedger": list(self.subframe_ledger[-200:]),
            }

            atomic_write_json(meta_path, checkpoint_meta)
            atomic_write_json(latest_index_path, checkpoint_meta)

            summary = {
                "savedAt": saved_at,
                "targetName": checkpoint_meta["targetName"],
                "stackCount": checkpoint_meta["stackCount"],
                "totalExp": checkpoint_meta["totalExp"],
                "masterFitsName": fits_name,
                "sessionDir": rel_session_dir,
            }
            self.last_checkpoint_info = summary
            logger.info(
                "Saved session checkpoint (%d frames, %.1fs) to %s",
                checkpoint_meta["stackCount"],
                checkpoint_meta["totalExp"],
                session_dir,
            )
            return summary

    def get_latest_checkpoint_info(self) -> Optional[Dict[str, Any]]:
        """Reads and validates the latest saved checkpoint metadata from storage_root."""
        try:
            latest_index_path = safe_resolve(self.storage_root, "latest_checkpoint.json")
            if not latest_index_path.is_file():
                return None
            payload = json.loads(latest_index_path.read_text(encoding="utf-8"))
            if not isinstance(payload, dict):
                return None
            stacker_rel = payload.get("stackerFile")
            if not stacker_rel:
                return None
            stacker_path = safe_resolve(self.storage_root, str(stacker_rel))
            if not stacker_path.is_file():
                return None
            return {
                "savedAt": payload.get("savedAt"),
                "targetName": payload.get("targetName") or "unnamed_target",
                "stackCount": int(payload.get("stackCount", 0)),
                "totalExp": float(payload.get("totalExp", 0.0)),
                "masterFitsName": payload.get("masterFitsName"),
                "sessionDir": payload.get("sessionDir"),
                "subframeCount": len(payload.get("subframeLedger") or []),
            }
        except Exception as exc:
            logger.warning("Could not read latest checkpoint metadata: %s", exc)
            return None

    def get_autosave_status(self) -> Dict[str, Any]:
        """Returns auto-save configuration and latest checkpoint availability."""
        with self._lock:
            latest = self.get_latest_checkpoint_info()
            return {
                "enabled": self.autosave_enabled,
                "checkpointInterval": self.checkpoint_interval,
                "storageRoot": str(self.storage_root),
                "lastCheckpoint": self.last_checkpoint_info or latest,
                "hasResumableCheckpoint": latest is not None,
                "resumableCheckpoint": latest,
            }

    def update_autosave_settings(
        self,
        enabled: Optional[bool] = None,
        checkpoint_interval: Optional[int] = None,
    ) -> Dict[str, Any]:
        """Updates auto-save toggle and checkpoint interval."""
        with self._lock:
            if enabled is not None:
                self.autosave_enabled = bool(enabled)
            if checkpoint_interval is not None:
                interval = int(checkpoint_interval)
                if interval < 1 or interval > 100:
                    raise ValueError("checkpointInterval must be between 1 and 100.")
                self.checkpoint_interval = interval
            return self.get_autosave_status()

    def resume_latest_checkpoint(self) -> Dict[str, Any]:
        """Restores WelfordStacker buffers, metadata, ledger, and alignment anchor from the latest checkpoint."""
        with self._lock:
            latest_index_path = safe_resolve(self.storage_root, "latest_checkpoint.json")
            if not latest_index_path.is_file():
                raise FileNotFoundError("No saved checkpoint found to resume.")

            meta = json.loads(latest_index_path.read_text(encoding="utf-8"))
            stacker_rel = str(meta.get("stackerFile") or "")
            session_rel = str(meta.get("sessionDir") or "")
            if not stacker_rel:
                raise ValueError("Checkpoint metadata is missing stackerFile.")

            stacker_path = safe_resolve(self.storage_root, stacker_rel)
            if not stacker_path.is_file():
                raise FileNotFoundError(f"Checkpoint stacker file not found: {stacker_path}")

            self.stacker.load_checkpoint(stacker_path)
            if self.stacker.mean is None:
                raise RuntimeError("Restored checkpoint contains no master stack buffer.")

            self.total_exp_seconds = float(meta.get("totalExp", 0.0))
            self.last_fwhm = float(meta.get("lastFwhm", 0.0))
            self.last_quality_score = float(meta.get("lastQualityScore", 0.0))
            self.rejected_frames = int(meta.get("rejectedFrames", 0))
            self.last_clipped_pixels = int(meta.get("lastClippedPixels", 0))
            self.baseline_fwhm = meta.get("baselineFwhm")
            self.baseline_sigma = meta.get("baselineSigma")
            zone_fwhm = meta.get("lastZoneFwhm")
            if isinstance(zone_fwhm, list) and len(zone_fwhm) == 3:
                self.last_zone_fwhm = zone_fwhm
            self.last_frame_name = meta.get("lastFrameName")

            saved_meta = meta.get("sessionMetadata")
            if isinstance(saved_meta, dict):
                self.set_metadata(saved_meta)

            saved_render = meta.get("renderSettings")
            if isinstance(saved_render, dict):
                for key in DEFAULT_RENDER_SETTINGS:
                    if key in saved_render and saved_render[key] is not None:
                        self.render_settings[key] = saved_render[key]

            saved_ledger = meta.get("subframeLedger")
            if isinstance(saved_ledger, list):
                self.subframe_ledger = list(saved_ledger[-200:])

            if session_rel:
                self.session_dir = safe_resolve(self.storage_root, session_rel)

            # Rebuild alignment reference anchor directly from the restored master stack
            restored = self.stacker.mean
            if restored.ndim == 3 and restored.shape[2] >= 3:
                gray = (
                    0.2126 * restored[:, :, 0]
                    + 0.7152 * restored[:, :, 1]
                    + 0.0722 * restored[:, :, 2]
                ).astype(np.float32)
            elif restored.ndim == 3:
                gray = restored[:, :, 0].astype(np.float32)
            else:
                gray = restored.astype(np.float32)

            self.ref_frame = gray
            self.ref_raw_rgb = restored.astype(np.float32, copy=True)
            self.ref_anchor = build_reference_anchor(gray)
            self.fwhm_tracker = RollingFWHMTracker(maxlen=5, blur_threshold_ratio=0.25)
            if self.last_fwhm > 0:
                self.fwhm_tracker.add_measurement(self.last_fwhm)

            self.last_checkpoint_info = {
                "savedAt": meta.get("savedAt"),
                "targetName": meta.get("targetName") or "unnamed_target",
                "stackCount": self.stacker.total_frames_processed,
                "totalExp": round(self.total_exp_seconds, 2),
                "masterFitsName": meta.get("masterFitsName"),
                "sessionDir": session_rel,
            }
            self.last_alert_message = (
                f"Resumed checkpoint ({self.stacker.total_frames_processed} frames, "
                f"{self.total_exp_seconds:.1f}s) for {self.last_checkpoint_info['targetName']}."
            )

            rendered = self.render_master_preview()
            return {
                "checkpoint": self.last_checkpoint_info,
                "preview": rendered["preview"],
                "telemetry": rendered["telemetry"],
            }

    def set_metadata(self, patch: Dict[str, Any]) -> Dict[str, Any]:
        """Updates session observing metadata (target, optics, site coordinates)."""
        with self._lock:
            for k in ("objectName", "raHours", "decDeg", "focalLengthMm", "sensorName", "siteLat", "siteLon"):
                if k in patch:
                    self.session_metadata[k] = patch[k]
            return dict(self.session_metadata)

    def build_telemetry_dict(self) -> Dict[str, Any]:
        """Constructs complete telemetry payload for API and WebSocket."""
        stack_count = self.stacker.total_frames_processed
        snr_gain = round(math.sqrt(max(1, stack_count)), 2)
        cal_status = self.calibration.get_status()
        total_ram = round(self.stacker.get_memory_usage_mb() + cal_status.get("ramMb", 0.0), 2)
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
            "ramMb": total_ram,
            "zoneFwhm": self.last_zone_fwhm,
            "histogram": self.last_histogram,
            "renderSettings": dict(self.render_settings),
            "calibration": cal_status,
            "autosave": self.get_autosave_status(),
            "sessionMetadata": dict(self.session_metadata),
            "mount": dict(self.active_mount) if self.active_mount else None,
            "pairing": pairing_manager.get_status(),
            "subframes": list(self.subframe_ledger[-30:]),
            "alertMessage": self.last_alert_message,
            "intervalometerRunning": intervalometer.is_running,
            "license": license_manager.status.to_dict(),
        }

    def _apply_stretch(self, linear_img: np.ndarray) -> np.ndarray:
        """Applies user-configured display transfer curve (Arcsinh, MTF, GHS, or Linear)."""
        if not self.render_settings.get("revealDeepSky", True):
            return (np.clip(linear_img, 0.0, 1.0) * 255.0).astype(np.uint8)

        mode = str(self.render_settings.get("stretchMode", "asinh")).lower()
        target_bg = float(np.clip(self.render_settings.get("targetBg", 0.22), 0.05, 0.6))
        asinh_beta = float(np.clip(self.render_settings.get("asinhBeta", 65.0), 1.0, 500.0))

        if mode == "linear":
            return (np.clip(linear_img, 0.0, 1.0) * 255.0).astype(np.uint8)
        if mode == "mtf":
            return auto_stretch(linear_img, target_bg=target_bg, preserve_saturation=False)
        if mode == "ghs":
            return apply_ghs_stretch(
                linear_img,
                stretch_d=float(self.render_settings.get("ghsD", 3.5)),
                local_b=float(self.render_settings.get("ghsB", 1.5)),
                symmetry_sp=float(self.render_settings.get("ghsSp", 0.12)),
                highlight_hp=float(self.render_settings.get("ghsHp", 0.92)),
                black_point=float(self.render_settings.get("blackPoint", 0.0)),
            )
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

            if cfg.get("chromaticAlign", False) and stack_count >= 2 and work.ndim == 3:
                work = align_chromatic_channels(work)

            if cfg.get("scnrGreen", True) and work.ndim == 3:
                scnr_amt = float(np.clip(cfg.get("scnrAmount", 0.65), 0.0, 1.0))
                work = apply_scnr_color_balance(work, amount=scnr_amt)

            if cfg.get("neuralDenoise", True):
                strength = float(np.clip(cfg.get("denoiseStrength", 0.55), 0.0, 1.5))
                work = neural_engine.denoise(work, strength=strength)

            if cfg.get("deconvolveStars", False):
                iters = int(np.clip(cfg.get("deconvIterations", 4), 1, 12))
                work = deconvolve_stars_rl(work, iterations=iters)

            star_red = float(cfg.get("starReduction", 0.0))
            if star_red > 1e-3:
                work = apply_star_reduction(work, amount=star_red)

            sharpen = float(cfg.get("waveletSharpen", 0.0))
            clarity = float(cfg.get("localClarity", 0.0))
            if sharpen > 1e-3 or abs(clarity) > 1e-3:
                work = apply_wavelet_clarity(work, sharpen=sharpen, clarity=clarity)

            self.last_processed_linear = work.astype(np.float32, copy=True)

            stretched = self._apply_stretch(work)
            graded = apply_photographic_grading(stretched, cfg)
            self.last_histogram = _compute_rgb_histogram(graded)

            webp_bytes, webp_b64 = _encode_webp_rgb(graded, quality=88)
            self.last_preview_webp_bytes = webp_bytes
            self.last_preview_webp_b64 = webp_b64
            self.last_compute_ms = round((time.perf_counter() - t0) * 1000.0, 2)

            return {
                "preview": self.last_preview_webp_b64,
                "telemetry": self.build_telemetry_dict(),
            }

    def auto_enhance(self) -> Dict[str, Any]:
        """Computes empirical grading recipe from real stacked pixels and re-renders."""
        with self._lock:
            if self.stacker.mean is None or self.stacker.total_frames_processed == 0:
                raise ValueError("No stacked frames available to auto-enhance.")
            recipe = compute_auto_enhance_recipe(self.stacker.get_result())
            return self.update_render_settings(recipe)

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
        """Ingests sub-exposure through universal loader, calibration, gates, alignment, West-Welford stack, and neural grading."""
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

            # Apply loaded Master Dark / Flat / Bias calibration if shapes match (with mismatch warnings)
            frame = self.calibration.calibrate_light(frame)
            cal_warnings = self.calibration.get_light_warnings()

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
            if is_blur:
                self.last_alert_message = blur_msg
            elif cal_warnings:
                self.last_alert_message = cal_warnings[0]["message"]
            else:
                self.last_alert_message = None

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

            # Auto-save accepted raw subframe and periodic Welford/FITS checkpoints
            if self.autosave_enabled:
                self._save_accepted_subframe(
                    image_bytes,
                    filename=filename,
                    frame_index=self.stacker.total_frames_processed,
                )
                if self.stacker.total_frames_processed % self.checkpoint_interval == 0:
                    try:
                        self.save_checkpoint()
                    except Exception as cp_err:
                        logger.warning("Periodic checkpoint save failed: %s", cp_err)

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

    # Reload persistent calibration masters from disk on startup
    try:
        session.calibration.load_from_disk()
    except Exception as exc:
        logger.warning("Could not reload calibration masters on startup: %s", exc)

    tether_daemon = GPhotoTetherDaemon(on_frame_callback=on_tether_frame, simulate=False)
    tether_daemon.start()

    yield

    intervalometer.stop_sequence()
    tether_daemon.stop()
    if session.autosave_enabled and session.stacker.total_frames_processed > 0:
        try:
            session.save_checkpoint(force=True)
        except Exception as exc:
            logger.warning("Failed to save shutdown checkpoint: %s", exc)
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

raw_origins = os.environ.get("ASTROLINK_ALLOWED_ORIGINS", "*").strip()
if raw_origins == "*" or not raw_origins:
    cors_origins = ["*"]
    cors_credentials = False
else:
    cors_origins = [o.strip() for o in raw_origins.split(",") if o.strip()]
    cors_credentials = True

app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=cors_credentials,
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


@app.get("/api/health")
async def health_check():
    """Lightweight cloud container health check endpoint."""
    return {
        "status": "ok",
        "neuralProvider": neural_engine.provider_name,
        "stackCount": session.stacker.total_frames_processed,
    }


@app.post("/api/upload")
async def upload_frame(
    file: UploadFile = File(...),
    exposure_seconds: float = Query(30.0, ge=0.05, le=3600.0),
    pair_code: Optional[str] = Query(None),
    device_name: Optional[str] = Query(None),
):
    """Ingests multipart sub-exposures through universal decoding into West-Welford Stacker."""
    try:
        data = await file.read()
        filename = file.filename or "sub_exposure.jpg"
        if pair_code:
            pairing_manager.record_upload(pair_code, device_name or "Remote Phone")

        result = session.process_sub_exposure(data, filename=filename, sub_exp_seconds=exposure_seconds)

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


@app.post("/api/auto-enhance")
async def auto_enhance_master():
    """Computes an empirical enhancement recipe from real pixel statistics and applies it."""
    if session.stacker.mean is None or session.stacker.total_frames_processed == 0:
        raise HTTPException(status_code=400, detail="No stacked subframes available to enhance.")
    try:
        rendered = session.auto_enhance()
        telemetry = rendered["telemetry"]
        preview = rendered["preview"]
        await ws_manager.broadcast_json({
            "type": "telemetry",
            **telemetry,
            "preview": preview,
        })
        if session.last_preview_webp_bytes:
            await ws_manager.broadcast_bytes(session.last_preview_webp_bytes)
        return {"status": "enhanced", "telemetry": telemetry, "preview": preview}
    except Exception as e:
        logger.error("Auto-enhance failed: %s", e, exc_info=True)
        raise HTTPException(status_code=500, detail=f"Auto-enhance failed: {str(e)}")


@app.post("/api/calibration/upload")
async def upload_calibration_frame(
    file: UploadFile = File(...),
    frame_type: str = Query(..., pattern="^(dark|flat|bias)$"),
):
    """Uploads a real Dark, Flat, or Bias calibration subframe into CalibrationBank."""
    try:
        data = await file.read()
        arr = load_universal_frame(data)
        cal_status = session.calibration.add_frame(frame_type, arr)
        accepted = cal_status.get("accepted", True)
        warning = cal_status.get("warning")
        if not accepted and warning:
            session.last_alert_message = warning.get("message")
        telemetry = session.build_telemetry_dict()
        await ws_manager.broadcast_json({
            "type": "telemetry",
            **telemetry,
            "preview": session.last_preview_webp_b64,
        })
        if not accepted:
            return JSONResponse(
                status_code=status.HTTP_409_CONFLICT,
                content={
                    "status": "mismatch_rejected",
                    "warning": warning,
                    "calibration": cal_status,
                    "telemetry": telemetry,
                },
            )
        return {"status": "accepted", "calibration": cal_status, "telemetry": telemetry}
    except Exception as e:
        logger.error("Calibration upload failed: %s", e, exc_info=True)
        raise HTTPException(status_code=400, detail=f"Calibration upload failed: {str(e)}")


@app.get("/api/autosave/status")
async def get_autosave_status():
    """Returns auto-save settings, storage root, and latest checkpoint status."""
    return session.get_autosave_status()


@app.post("/api/autosave/settings")
async def update_autosave_settings(payload: Dict[str, Any]):
    """Toggles auto-save and/or updates the periodic checkpoint frame interval."""
    enabled = payload.get("enabled") if "enabled" in payload else None
    interval = payload.get("checkpointInterval") if "checkpointInterval" in payload else None
    try:
        autosave_status = session.update_autosave_settings(
            enabled=enabled,
            checkpoint_interval=interval,
        )
        telemetry = session.build_telemetry_dict()
        await ws_manager.broadcast_json({
            "type": "telemetry",
            **telemetry,
            "preview": session.last_preview_webp_b64,
        })
        return {"status": "updated", "autosave": autosave_status, "telemetry": telemetry}
    except (ValueError, TypeError) as err:
        raise HTTPException(status_code=400, detail=str(err))


@app.get("/api/checkpoints/latest")
async def get_latest_checkpoint():
    """Inspects the latest saved session checkpoint on disk."""
    latest = session.get_latest_checkpoint_info()
    return {
        "available": latest is not None,
        "checkpoint": latest,
        "autosave": session.get_autosave_status(),
    }


@app.post("/api/checkpoints/save")
async def save_checkpoint_now():
    """Manually triggers an immediate atomic Welford + FITS checkpoint write."""
    if session.stacker.mean is None or session.stacker.total_frames_processed == 0:
        raise HTTPException(status_code=400, detail="No stacked frames available to checkpoint.")
    try:
        summary = session.save_checkpoint(force=True)
        telemetry = session.build_telemetry_dict()
        await ws_manager.broadcast_json({
            "type": "telemetry",
            **telemetry,
            "preview": session.last_preview_webp_b64,
        })
        return {"status": "saved", "checkpoint": summary, "telemetry": telemetry}
    except Exception as exc:
        logger.error("Manual checkpoint save failed: %s", exc, exc_info=True)
        raise HTTPException(status_code=500, detail=f"Checkpoint save failed: {str(exc)}")


@app.post("/api/checkpoints/resume")
async def resume_latest_checkpoint():
    """Resumes the latest saved disk checkpoint into the active AstrophotographySession."""
    try:
        resumed = session.resume_latest_checkpoint()
        telemetry = resumed["telemetry"]
        preview = resumed["preview"]
        await ws_manager.broadcast_json({
            "type": "telemetry",
            **telemetry,
            "preview": preview,
        })
        if session.last_preview_webp_bytes:
            await ws_manager.broadcast_bytes(session.last_preview_webp_bytes)
        return {
            "status": "resumed",
            "checkpoint": resumed["checkpoint"],
            "telemetry": telemetry,
            "preview": preview,
        }
    except FileNotFoundError as err:
        raise HTTPException(status_code=404, detail=str(err))
    except ValueError as err:
        raise HTTPException(status_code=400, detail=str(err))
    except Exception as exc:
        logger.error("Checkpoint resume failed: %s", exc, exc_info=True)
        raise HTTPException(status_code=500, detail=f"Checkpoint resume failed: {str(exc)}")


@app.get("/api/calibration/status")
async def get_calibration_status():
    """Returns current Dark, Flat, and Bias master frame counts and RAM footprint."""
    return session.calibration.get_status()


@app.post("/api/calibration/clear")
async def clear_calibration_frames(payload: Optional[Dict[str, Any]] = None):
    """Clears one or all calibration master frames."""
    frame_type = str((payload or {}).get("frame_type", "all")).lower()
    try:
        cal_status = session.calibration.clear(frame_type)
        telemetry = session.build_telemetry_dict()
        await ws_manager.broadcast_json({
            "type": "telemetry",
            **telemetry,
            "preview": session.last_preview_webp_b64,
        })
        return {"status": "cleared", "calibration": cal_status, "telemetry": telemetry}
    except ValueError as err:
        raise HTTPException(status_code=400, detail=str(err))


@app.post("/api/session/metadata")
async def update_session_metadata(payload: Dict[str, Any]):
    """Saves observing target, RA/Dec coordinates, optics focal length, and site location."""
    meta = session.set_metadata(payload)
    telemetry = session.build_telemetry_dict()
    await ws_manager.broadcast_json({
        "type": "telemetry",
        **telemetry,
        "preview": session.last_preview_webp_b64,
    })
    return {"status": "saved", "metadata": meta, "telemetry": telemetry}


@app.post("/api/pair/create")
async def create_pairing_code(payload: Optional[Dict[str, Any]] = None):
    """Generates a 6-character pairing code for QR mobile phone camera / remote bridge pairing."""
    target_name = str((payload or {}).get("targetName", "")).strip()
    created = pairing_manager.create_code(target_name=target_name or None)
    return created


@app.post("/api/pair/join")
async def join_pairing_code(payload: Dict[str, Any]):
    """Pairs a mobile camera or USB camera bridge node to a session code."""
    code = str(payload.get("code", "")).strip().upper()
    device_name = str(payload.get("deviceName", "Remote Camera")).strip()
    device_kind = str(payload.get("deviceKind", "phone")).strip()
    try:
        entry = pairing_manager.join_code(code, device_name=device_name, device_kind=device_kind)
        await ws_manager.broadcast_json({
            "type": "telemetry",
            **session.build_telemetry_dict(),
            "preview": session.last_preview_webp_b64,
        })
        return {"status": "paired", **entry}
    except ValueError as err:
        raise HTTPException(status_code=404, detail=str(err))


@app.get("/api/pair/status")
async def get_pairing_status(code: Optional[str] = Query(None)):
    """Returns active pairing code and connected devices."""
    return pairing_manager.get_status(code=code)


@app.post("/api/hardware/probe-network")
async def probe_network_hardware(payload: Dict[str, Any]):
    """Probes a real ASCOM Alpaca (:11111) or INDI (:7624) server on the network."""
    host = str(payload.get("host", "127.0.0.1")).strip()
    protocol = str(payload.get("protocol", "alpaca")).strip().lower()
    default_port = 11111 if protocol == "alpaca" else 7624
    port = int(payload.get("port", default_port))
    use_tls = bool(payload.get("useTls", False))

    try:
        if protocol == "indi":
            return probe_indi_server(host, port=port)
        return probe_alpaca_server(host, port=port, use_tls=use_tls)
    except ValueError as err:
        raise HTTPException(status_code=400, detail=str(err))


@app.post("/api/hardware/mount/connect")
async def connect_network_mount(payload: Dict[str, Any]):
    """Connects AstroLink session to a real ASCOM Alpaca telescope mount."""
    host = str(payload.get("host", "")).strip()
    port = int(payload.get("port", 11111))
    device_num = int(payload.get("deviceNumber", 0))
    use_tls = bool(payload.get("useTls", False))
    try:
        mount_status = get_alpaca_mount_status(host, port=port, device_num=device_num, use_tls=use_tls)
        if not mount_status.get("connected"):
            raise HTTPException(status_code=502, detail="Alpaca telescope did not return live coordinates.")
        session.active_mount = mount_status
        await ws_manager.broadcast_json({
            "type": "telemetry",
            **session.build_telemetry_dict(),
            "preview": session.last_preview_webp_b64,
        })
        return mount_status
    except ValueError as err:
        raise HTTPException(status_code=400, detail=str(err))


@app.get("/api/hardware/mount/status")
async def get_connected_mount_status():
    """Fetches live RA/Dec/Alt/Az telemetry from the currently connected Alpaca mount."""
    if not session.active_mount:
        return {"connected": False}
    cfg = session.active_mount
    mount_status = get_alpaca_mount_status(
        cfg["host"],
        port=int(cfg.get("port", 11111)),
        device_num=int(cfg.get("deviceNumber", 0)),
    )
    session.active_mount = mount_status
    return mount_status


@app.post("/api/hardware/mount/slew")
async def slew_connected_mount(payload: Dict[str, Any]):
    """Commands connected ASCOM Alpaca mount to slew to target RA/Dec coordinates."""
    if not session.active_mount:
        raise HTTPException(status_code=400, detail="No telescope mount connected yet.")
    ra_hours = float(payload.get("raHours"))
    dec_deg = float(payload.get("decDeg"))
    cfg = session.active_mount
    try:
        res = slew_alpaca_mount(
            cfg["host"],
            port=int(cfg.get("port", 11111)),
            ra_hours=ra_hours,
            dec_deg=dec_deg,
            device_num=int(cfg.get("deviceNumber", 0)),
        )
        return res
    except (ValueError, RuntimeError) as err:
        raise HTTPException(status_code=400, detail=str(err))


@app.get("/api/download/camera-agent")
async def download_camera_agent():
    """Serves the standalone USB DSLR/Folder bridge script for local rigs connecting to cloud servers."""
    agent_path = PROJECT_ROOT / "astrolink_camera_agent.py"
    if not agent_path.is_file():
        raise HTTPException(status_code=404, detail="Camera agent script not found.")
    return FileResponse(
        path=agent_path,
        media_type="text/x-python",
        filename="astrolink_camera_agent.py",
    )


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


@app.get("/api/export")
async def export_master_stack(
    format: str = Query("tiff", pattern="^(tiff|fits|png|jpeg)$"),
    processed: bool = Query(False),
):
    """Exports master stack as 16-bit TIFF (default), 32-bit float FITS, 8-bit PNG, or graded JPEG."""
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
        meta = session.session_metadata

        if format == "fits":
            hdu = session._build_master_fits_hdu(linear_img)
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

        if format in ("png", "jpeg"):
            stretched_u8 = session._apply_stretch(linear_img)
            if processed:
                stretched_u8 = apply_photographic_grading(stretched_u8, session.render_settings)
            bgr_u8 = cv2.cvtColor(stretched_u8, cv2.COLOR_RGB2BGR) if stretched_u8.ndim == 3 else stretched_u8
            ext = ".jpg" if format == "jpeg" else ".png"
            params = [cv2.IMWRITE_JPEG_QUALITY, 94] if format == "jpeg" else []
            ok, encoded = cv2.imencode(ext, bgr_u8, params)
            if not ok:
                raise RuntimeError(f"{format.upper()} encoding failed.")
            return Response(
                content=encoded.tobytes(),
                media_type="image/jpeg" if format == "jpeg" else "image/png",
                headers={
                    "Content-Disposition": f"attachment; filename=master_stack_preview{ext}",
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

                started = intervalometer.start_sequence(
                    exposure_seconds=exposure_seconds,
                    frame_count=frame_count,
                    delay_seconds=delay_seconds,
                    iso=iso,
                    bulb_mode=bulb_mode,
                )
                await websocket.send_json({
                    "type": "command_response",
                    "command": "START_SEQUENCE",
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

            elif command == "AUTO_ENHANCE":
                if session.stacker.total_frames_processed > 0:
                    rendered = session.auto_enhance()
                    await ws_manager.broadcast_json({
                        "type": "telemetry",
                        **rendered["telemetry"],
                        "preview": rendered["preview"],
                    })
                    if session.last_preview_webp_bytes:
                        await ws_manager.broadcast_bytes(session.last_preview_webp_bytes)

            elif command == "SET_METADATA":
                meta_patch = cmd_data.get("metadata") if isinstance(cmd_data.get("metadata"), dict) else cmd_data
                session.set_metadata(meta_patch)
                await ws_manager.broadcast_json({
                    "type": "telemetry",
                    **session.build_telemetry_dict(),
                    "preview": session.last_preview_webp_b64,
                })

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
