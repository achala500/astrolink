"""Real-world astronomical master calibration bank (Dark, Flat, Bias).

Maintains O(1) memory running float32 means for calibration frames so incoming
Light subframes undergo proper thermal/dark-current subtraction and flat-field
vignetting/dust correction before alignment and stacking.

Supports atomic 32-bit FITS persistence on disk with metadata headers (frame type,
count, sensor shape) and structured shape-mismatch warnings instead of silent resets
or silent skips.
"""

from __future__ import annotations

import logging
import os
import sys
import tempfile
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union

import numpy as np

from backend.app.storage import safe_resolve

logger = logging.getLogger("astrolink.calibration")

VALID_CAL_TYPES = ("dark", "flat", "bias")


def _format_shape(shape: Tuple[int, ...]) -> str:
    return "x".join(str(d) for d in shape)


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class CalibrationBank:
    """In-place streaming master Dark, Flat, and Bias calibration frame bank with disk library persistence."""

    def __init__(self, storage_dir: Optional[Union[str, Path]] = None) -> None:
        self._lock = threading.RLock()
        self._storage_dir: Optional[Path] = Path(storage_dir).resolve() if storage_dir is not None else None
        self._means: Dict[str, Optional[np.ndarray]] = {
            "dark": None,
            "flat": None,
            "bias": None,
        }
        self._counts: Dict[str, int] = {
            "dark": 0,
            "flat": 0,
            "bias": 0,
        }
        self._shapes: Dict[str, Optional[Tuple[int, ...]]] = {
            "dark": None,
            "flat": None,
            "bias": None,
        }
        self._persisted: Dict[str, bool] = {
            "dark": False,
            "flat": False,
            "bias": False,
        }
        self._saved_at: Dict[str, Optional[str]] = {
            "dark": None,
            "flat": None,
            "bias": None,
        }
        self._upload_warnings: Dict[str, Dict[str, Any]] = {}
        self._light_warnings: List[Dict[str, Any]] = []
        self._last_warning: Optional[Dict[str, Any]] = None

        if self._storage_dir is not None:
            self._storage_dir.mkdir(parents=True, exist_ok=True)
            self.load_from_disk()

    def set_storage_dir(self, storage_dir: Optional[Union[str, Path]], reload: bool = True) -> Dict[str, Any]:
        """Configures or updates the calibration library directory on disk."""
        with self._lock:
            self._storage_dir = Path(storage_dir).resolve() if storage_dir is not None else None
            if self._storage_dir is not None:
                self._storage_dir.mkdir(parents=True, exist_ok=True)
                if reload:
                    self.load_from_disk()
            return self.get_status()

    def _master_path(self, ftype: str) -> Optional[Path]:
        if self._storage_dir is None:
            return None
        return safe_resolve(self._storage_dir, f"master_{ftype}.fits")

    def _save_master_fits(self, ftype: str) -> None:
        """Atomically writes a 32-bit float FITS master with frame type, count, and shape headers."""
        target = self._master_path(ftype)
        arr = self._means[ftype]
        shape = self._shapes[ftype]
        count = self._counts[ftype]
        if target is None or arr is None or shape is None or count <= 0:
            return

        from astropy.io import fits

        fits_data = np.transpose(arr, (2, 0, 1)) if arr.ndim == 3 else arr
        hdu = fits.PrimaryHDU(fits_data.astype(np.float32, copy=False))
        saved_at = _utc_now_iso()
        hdu.header["CALTYPE"] = (ftype, "Calibration master frame type")
        hdu.header["CALCNT"] = (int(count), "Number of stacked calibration subframes")
        hdu.header["CALSHAPE"] = (_format_shape(shape), "Original tensor shape HxWxC or HxW")
        hdu.header["CALH"] = (int(shape[0]), "Sensor height (px)")
        hdu.header["CALW"] = (int(shape[1]), "Sensor width (px)")
        hdu.header["CALC"] = (int(shape[2]) if len(shape) == 3 else 0, "Channel count (0 for 2D)")
        hdu.header["DATE-CAL"] = (saved_at, "UTC master calibration timestamp")

        target.parent.mkdir(parents=True, exist_ok=True)
        tmp_path: Optional[Path] = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="wb",
                dir=str(target.parent),
                prefix=f".{target.name}.",
                suffix=".tmp",
                delete=False,
            ) as tmp_file:
                tmp_path = Path(tmp_file.name)
                hdu.writeto(tmp_file, overwrite=True)
                tmp_file.flush()
                os.fsync(tmp_file.fileno())
            os.replace(str(tmp_path), str(target))
            tmp_path = None
            self._persisted[ftype] = True
            self._saved_at[ftype] = saved_at
        finally:
            if tmp_path is not None and tmp_path.exists():
                try:
                    tmp_path.unlink()
                except OSError as exc:
                    logger.debug("Failed to remove temporary calibration FITS %s: %s", tmp_path, exc)

    def _delete_master_fits(self, ftype: str) -> None:
        target = self._master_path(ftype)
        if target is not None and target.exists():
            try:
                target.unlink()
            except OSError as exc:
                logger.warning("Could not delete persisted %s master %s: %s", ftype, target, exc)
        self._persisted[ftype] = False
        self._saved_at[ftype] = None

    def load_from_disk(self) -> Dict[str, Any]:
        """Reloads persisted 32-bit FITS calibration masters from storage_dir."""
        with self._lock:
            if self._storage_dir is None or not self._storage_dir.exists():
                return self.get_status()

            from astropy.io import fits

            for ftype in VALID_CAL_TYPES:
                path = self._master_path(ftype)
                if path is None or not path.is_file():
                    continue
                try:
                    with fits.open(path, memmap=False) as hdul:
                        hdu = hdul[0]
                        if hdu.data is None:
                            continue
                        raw = np.asarray(hdu.data, dtype=np.float32)
                        header = hdu.header
                        channels = int(header.get("CALC", 0))
                        if raw.ndim == 3 and (channels > 0 or raw.shape[0] in (1, 3, 4)):
                            arr = np.ascontiguousarray(np.transpose(raw, (1, 2, 0)), dtype=np.float32)
                        else:
                            arr = np.ascontiguousarray(raw, dtype=np.float32)

                        count = max(1, int(header.get("CALCNT", 1)))
                        saved_at = str(header.get("DATE-CAL", "")) or None

                        self._means[ftype] = arr
                        self._counts[ftype] = count
                        self._shapes[ftype] = tuple(arr.shape)
                        self._persisted[ftype] = True
                        self._saved_at[ftype] = saved_at
                        logger.info(
                            "Reloaded persisted %s master from %s (%d frames, shape=%s)",
                            ftype,
                            path,
                            count,
                            arr.shape,
                        )
                except Exception as exc:
                    logger.warning("Failed to reload calibration master %s from %s: %s", ftype, path, exc)

            return self.get_status()

    def add_frame(self, frame_type: str, frame: np.ndarray) -> Dict[str, Any]:
        """Accumulates a calibration sub-exposure into the master mean for frame_type.

        If a master already exists with a different tensor shape, preserves the existing master
        and records a structured shape-mismatch warning instead of silently resetting it.
        """
        ftype = str(frame_type).strip().lower()
        if ftype not in VALID_CAL_TYPES:
            raise ValueError(f"Unsupported calibration frame_type '{frame_type}'. Must be one of {VALID_CAL_TYPES}.")

        x = frame.astype(np.float32, copy=False)
        with self._lock:
            existing = self._means[ftype]
            if existing is not None and self._shapes[ftype] is not None and self._shapes[ftype] != tuple(x.shape):
                expected = list(self._shapes[ftype])
                incoming = list(x.shape)
                warning = {
                    "code": "calibration_shape_mismatch",
                    "frameType": ftype,
                    "expectedShape": expected,
                    "incomingShape": incoming,
                    "message": (
                        f"Master {ftype} shape mismatch: existing master is {_format_shape(tuple(expected))}, "
                        f"incoming frame is {_format_shape(tuple(incoming))}. "
                        f"Clear existing {ftype} master before uploading a different sensor size."
                    ),
                    "timestamp": _utc_now_iso(),
                }
                self._upload_warnings[ftype] = warning
                self._last_warning = warning
                logger.warning("%s", warning["message"])
                status = self.get_status()
                status["accepted"] = False
                status["warning"] = warning
                return status

            if existing is None:
                self._means[ftype] = x.astype(np.float32, copy=True)
                self._counts[ftype] = 1
                self._shapes[ftype] = tuple(x.shape)
            else:
                n = self._counts[ftype] + 1
                existing += (x - existing) / float(n)
                self._counts[ftype] = n

            self._upload_warnings.pop(ftype, None)
            self._save_master_fits(ftype)
            status = self.get_status()
            status["accepted"] = True
            status["warning"] = None
            return status

    def clear(self, frame_type: str = "all") -> Dict[str, Any]:
        """Clears a specific calibration master or all masters (including persisted FITS files)."""
        ftype = str(frame_type).strip().lower()
        with self._lock:
            if ftype == "all":
                for key in VALID_CAL_TYPES:
                    self._means[key] = None
                    self._counts[key] = 0
                    self._shapes[key] = None
                    self._delete_master_fits(key)
                self._upload_warnings.clear()
                self._light_warnings.clear()
                self._last_warning = None
            elif ftype in VALID_CAL_TYPES:
                self._means[ftype] = None
                self._counts[ftype] = 0
                self._shapes[ftype] = None
                self._delete_master_fits(ftype)
                self._upload_warnings.pop(ftype, None)
                self._light_warnings = [w for w in self._light_warnings if w.get("frameType") != ftype]
                all_w = self._all_warnings_unlocked()
                self._last_warning = all_w[-1] if all_w else None
            else:
                raise ValueError(f"Unknown calibration type '{frame_type}'.")
            return self.get_status()

    def calibrate_light(self, light: np.ndarray) -> np.ndarray:
        """Applies Master Dark/Bias subtraction and normalized Master Flat division.

        Emits structured mismatch warnings whenever a loaded master cannot be applied
        due to a sensor shape mismatch instead of silently skipping calibration.
        """
        work = light.astype(np.float32, copy=True)
        with self._lock:
            self._light_warnings = []
            master_dark = self._means["dark"]
            master_bias = self._means["bias"]
            master_flat = self._means["flat"]
            light_shape = list(work.shape)

            def _record_light_mismatch(ftype: str, master_shape: Tuple[int, ...], detail: Optional[str] = None) -> None:
                msg = detail or (
                    f"Calibration skipped for Master {ftype.upper()}: master shape "
                    f"{_format_shape(master_shape)} does not match light frame shape {_format_shape(work.shape)}."
                )
                warn = {
                    "code": "light_calibration_shape_mismatch",
                    "frameType": ftype,
                    "masterShape": list(master_shape),
                    "lightShape": light_shape,
                    "message": msg,
                    "timestamp": _utc_now_iso(),
                }
                self._light_warnings.append(warn)
                self._last_warning = warn
                logger.warning("%s", msg)

            dark_applied = False
            if master_dark is not None and self._counts["dark"] > 0:
                if master_dark.shape == work.shape:
                    work = np.maximum(0.0, work - master_dark)
                    dark_applied = True
                else:
                    _record_light_mismatch("dark", master_dark.shape)

            if not dark_applied and master_bias is not None and self._counts["bias"] > 0:
                if master_bias.shape == work.shape:
                    work = np.maximum(0.0, work - master_bias)
                else:
                    _record_light_mismatch("bias", master_bias.shape)

            if master_flat is not None and self._counts["flat"] > 0:
                if master_flat.shape == work.shape:
                    if master_bias is not None and self._counts["bias"] > 0:
                        if master_bias.shape == master_flat.shape:
                            flat_clean = np.maximum(1e-4, master_flat - master_bias)
                        else:
                            _record_light_mismatch(
                                "bias",
                                master_bias.shape,
                                detail=(
                                    f"Skipped Master BIAS subtraction from Master FLAT: bias shape "
                                    f"{_format_shape(master_bias.shape)} does not match flat shape "
                                    f"{_format_shape(master_flat.shape)}."
                                ),
                            )
                            flat_clean = np.maximum(1e-4, master_flat)
                    else:
                        flat_clean = np.maximum(1e-4, master_flat)

                    if flat_clean.ndim == 3:
                        for c in range(flat_clean.shape[2]):
                            ch_flat = flat_clean[:, :, c]
                            med = max(1e-4, float(np.median(ch_flat)))
                            norm_flat = np.clip(ch_flat / med, 0.15, 4.0)
                            work[:, :, c] = work[:, :, c] / norm_flat
                    else:
                        med = max(1e-4, float(np.median(flat_clean)))
                        norm_flat = np.clip(flat_clean / med, 0.15, 4.0)
                        work = work / norm_flat
                else:
                    _record_light_mismatch("flat", master_flat.shape)

            if not self._light_warnings and not self._upload_warnings:
                self._last_warning = None

        return np.clip(work, 0.0, 1.0).astype(np.float32)

    def _all_warnings_unlocked(self) -> List[Dict[str, Any]]:
        return list(self._upload_warnings.values()) + list(self._light_warnings)

    def get_light_warnings(self) -> List[Dict[str, Any]]:
        """Returns mismatch warnings recorded during the most recent calibrate_light call."""
        with self._lock:
            return list(self._light_warnings)

    def get_memory_usage_mb(self) -> float:
        """Returns memory consumed by master calibration buffers in MB."""
        with self._lock:
            total_bytes = sys.getsizeof(self)
            for arr in self._means.values():
                if arr is not None:
                    total_bytes += arr.nbytes
            return float(total_bytes) / (1024.0 * 1024.0)

    def get_status(self) -> Dict[str, Any]:
        """Returns telemetry summary of loaded calibration masters, disk library state, and warnings."""
        with self._lock:
            warnings = self._all_warnings_unlocked()
            return {
                "darkCount": self._counts["dark"],
                "flatCount": self._counts["flat"],
                "biasCount": self._counts["bias"],
                "darkShape": list(self._shapes["dark"]) if self._shapes["dark"] else None,
                "flatShape": list(self._shapes["flat"]) if self._shapes["flat"] else None,
                "biasShape": list(self._shapes["bias"]) if self._shapes["bias"] else None,
                "persisted": dict(self._persisted),
                "savedAt": dict(self._saved_at),
                "storageDir": str(self._storage_dir) if self._storage_dir else None,
                "warnings": warnings,
                "lastWarning": self._last_warning,
                "ramMb": round(self.get_memory_usage_mb(), 2),
            }
