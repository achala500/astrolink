"""Real-world astronomical master calibration bank (Dark, Flat, Bias).

Maintains O(1) memory running float32 means for calibration frames so incoming
Light subframes undergo proper thermal/dark-current subtraction and flat-field
vignetting/dust correction before alignment and stacking.
"""

from __future__ import annotations

import logging
import sys
import threading
from typing import Any, Dict, Optional, Tuple

import numpy as np

logger = logging.getLogger("astrolink.calibration")

VALID_CAL_TYPES = ("dark", "flat", "bias")


class CalibrationBank:
    """In-place streaming master Dark, Flat, and Bias calibration frame bank."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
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

    def add_frame(self, frame_type: str, frame: np.ndarray) -> Dict[str, Any]:
        """Accumulates a calibration sub-exposure into the master mean for frame_type."""
        ftype = str(frame_type).strip().lower()
        if ftype not in VALID_CAL_TYPES:
            raise ValueError(f"Unsupported calibration frame_type '{frame_type}'. Must be one of {VALID_CAL_TYPES}.")

        x = frame.astype(np.float32, copy=False)
        with self._lock:
            existing = self._means[ftype]
            if existing is None or self._shapes[ftype] != x.shape:
                self._means[ftype] = x.astype(np.float32, copy=True)
                self._counts[ftype] = 1
                self._shapes[ftype] = tuple(x.shape)
            else:
                n = self._counts[ftype] + 1
                existing += (x - existing) / float(n)
                self._counts[ftype] = n

            return self.get_status()

    def clear(self, frame_type: str = "all") -> Dict[str, Any]:
        """Clears a specific calibration master or all masters."""
        ftype = str(frame_type).strip().lower()
        with self._lock:
            if ftype == "all":
                for key in VALID_CAL_TYPES:
                    self._means[key] = None
                    self._counts[key] = 0
                    self._shapes[key] = None
            elif ftype in VALID_CAL_TYPES:
                self._means[ftype] = None
                self._counts[ftype] = 0
                self._shapes[ftype] = None
            else:
                raise ValueError(f"Unknown calibration type '{frame_type}'.")
            return self.get_status()

    def calibrate_light(self, light: np.ndarray) -> np.ndarray:
        """Applies Master Dark/Bias subtraction and normalized Master Flat division."""
        work = light.astype(np.float32, copy=True)
        with self._lock:
            master_dark = self._means["dark"]
            master_bias = self._means["bias"]
            master_flat = self._means["flat"]

            if master_dark is not None and master_dark.shape == work.shape and self._counts["dark"] > 0:
                work = np.maximum(0.0, work - master_dark)
            elif master_bias is not None and master_bias.shape == work.shape and self._counts["bias"] > 0:
                work = np.maximum(0.0, work - master_bias)

            if master_flat is not None and master_flat.shape == work.shape and self._counts["flat"] > 0:
                if master_bias is not None and master_bias.shape == master_flat.shape and self._counts["bias"] > 0:
                    flat_clean = np.maximum(1e-4, master_flat - master_bias)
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

        return np.clip(work, 0.0, 1.0).astype(np.float32)

    def get_memory_usage_mb(self) -> float:
        """Returns memory consumed by master calibration buffers in MB."""
        with self._lock:
            total_bytes = sys.getsizeof(self)
            for arr in self._means.values():
                if arr is not None:
                    total_bytes += arr.nbytes
            return float(total_bytes) / (1024.0 * 1024.0)

    def get_status(self) -> Dict[str, Any]:
        """Returns telemetry summary of loaded calibration masters."""
        with self._lock:
            return {
                "darkCount": self._counts["dark"],
                "flatCount": self._counts["flat"],
                "biasCount": self._counts["bias"],
                "darkShape": list(self._shapes["dark"]) if self._shapes["dark"] else None,
                "flatShape": list(self._shapes["flat"]) if self._shapes["flat"] else None,
                "biasShape": list(self._shapes["bias"]) if self._shapes["bias"] else None,
                "ramMb": round(self.get_memory_usage_mb(), 2),
            }
