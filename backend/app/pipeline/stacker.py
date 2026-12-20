"""Streaming astrophotography stacker using West's weighted Welford algorithm.

Provides constant-memory (O(1) in frame count, <200MB) streaming accumulation of sub-exposures
with photometric quality weighting, luminance-coherent RGB 2.5-sigma outlier rejection,
satellite streak mask exclusion, and warped border footprint masking.
"""

from __future__ import annotations

import sys
from typing import Optional, Tuple

import numpy as np


class WelfordStacker:
    """Streaming weighted 2.5-sigma clipped stacker using West-Welford online statistics.

    Maintains per-pixel running weighted mean, M2 sum of weighted squared differences,
    accumulated weight sum, and valid integer counts without buffering past frames in RAM.
    """

    def __init__(
        self,
        shape: Optional[Tuple[int, ...]] = None,
        dtype: np.dtype = np.float32,
        sigma_clip: float = 2.5,
        min_samples_for_clip: int = 3,
    ):
        """Initializes the weighted Welford streaming stacker."""
        self._initial_shape = shape
        self.shape = shape
        self.dtype = dtype
        self.sigma_clip = float(sigma_clip)
        self.min_samples_for_clip = int(min_samples_for_clip)

        self.mean: Optional[np.ndarray] = None
        self.m2: Optional[np.ndarray] = None
        self.counts: Optional[np.ndarray] = None
        self.weight_sum: Optional[np.ndarray] = None
        self._scratch_a: Optional[np.ndarray] = None
        self._scratch_b: Optional[np.ndarray] = None
        self.total_frames_processed: int = 0
        self.last_clipped_pixels: int = 0
        self.last_weight: float = 1.0

        if shape is not None:
            self._init_buffers(shape)

    def _init_buffers(self, shape: Tuple[int, ...]) -> None:
        """Allocates running state arrays in-place."""
        self.shape = shape
        self.mean = np.zeros(shape, dtype=self.dtype)
        self.m2 = np.zeros(shape, dtype=self.dtype)
        self.counts = np.zeros(shape[:2], dtype=np.uint32)
        self.weight_sum = np.zeros(shape[:2], dtype=np.float32)
        self._scratch_a = None
        self._scratch_b = None

    def _ensure_scratch_buffers(self, shape: Tuple[int, ...]) -> Tuple[np.ndarray, np.ndarray]:
        """Lazily allocates and reuses at most two full-frame scratch buffers."""
        if self._scratch_a is None or self._scratch_a.shape != shape or self._scratch_a.dtype != self.dtype:
            self._scratch_a = np.empty(shape, dtype=self.dtype)
        if self._scratch_b is None or self._scratch_b.shape != shape or self._scratch_b.dtype != self.dtype:
            self._scratch_b = np.empty(shape, dtype=self.dtype)
        return self._scratch_a, self._scratch_b

    def reset(self) -> None:
        """Resets accumulator state to zero."""
        self.shape = self._initial_shape
        if self.shape is not None:
            self._init_buffers(self.shape)
        else:
            self.mean = None
            self.m2 = None
            self.counts = None
            self.weight_sum = None
            self._scratch_a = None
            self._scratch_b = None
        self.total_frames_processed = 0
        self.last_clipped_pixels = 0
        self.last_weight = 1.0

    def add_frame(
        self,
        frame: np.ndarray,
        mask: Optional[np.ndarray] = None,
        weight: float = 1.0,
        footprint: Optional[np.ndarray] = None,
    ) -> int:
        """Accumulates a single sub-exposure using West's weighted online recurrence.

        Args:
            frame: Incoming aligned sub-exposure (2D or 3D).
            mask: Optional boolean mask where True indicates pixels to exclude
                (e.g., satellite streaks).
            weight: Photometric quality weight (default 1.0 reduces identically to
                standard unweighted Welford).
            footprint: Optional 2D boolean mask where True denotes valid pixels inside
                the registered image boundary.

        Returns:
            Total count of frames fed to the stacker so far.
        """
        x = frame.astype(self.dtype, copy=False)
        eff_weight = float(max(0.05, weight))
        eff_w = np.float32(eff_weight)

        if self.mean is None or self.counts is None or self.m2 is None or self.weight_sum is None:
            self._init_buffers(x.shape)

        if self.mean is None or self.counts is None or self.m2 is None or self.weight_sum is None:
            raise RuntimeError("Stacker internal state buffers were not initialized correctly.")

        # Build 2D spatial inclusion mask (excluding satellite masks & outside-footprint padding)
        h, w = x.shape[:2]
        valid_2d = np.ones((h, w), dtype=bool)
        if mask is not None:
            if mask.ndim == 3:
                valid_2d &= ~np.any(mask.astype(bool, copy=False), axis=2)
            else:
                valid_2d &= ~mask.astype(bool, copy=False)
        if footprint is not None:
            valid_2d &= footprint.astype(bool, copy=False)

        buf_a, buf_b = self._ensure_scratch_buffers(x.shape)

        # 2.5-Sigma Clipping for pixels with sufficient history
        self.last_clipped_pixels = 0
        clip_candidates_2d = (self.counts >= self.min_samples_for_clip) & valid_2d

        if np.any(clip_candidates_2d):
            # Compute diff = |x - mean| in-place into buf_b
            np.subtract(x, self.mean, out=buf_b)
            np.abs(buf_b, out=buf_b)

            # Spatially stride diff (targeting at most 65,536 pixels; stride 1 on small frames)
            total_pixels = h * w
            if total_pixels > 65536:
                stride = max(1, int(np.ceil(np.sqrt(total_pixels / 65536.0))))
            else:
                stride = 1
            diff_sample = buf_b[::stride, ::stride]
            med_diff = float(np.median(diff_sample))
            sigma_frame = max(1e-4, 1.4826 * float(np.median(np.abs(diff_sample - np.float32(med_diff)))))

            # Compute variance -> std -> threshold in-place in buf_a
            self.get_variance(out=buf_a)
            np.maximum(buf_a, np.float32(0.0), out=buf_a)
            np.sqrt(buf_a, out=buf_a)

            # Account for small-sample Student-t variance underestimation when n < 8
            scale_2d = np.where(
                self.counts < 8,
                np.float32(self.sigma_clip * 1.35),
                np.float32(self.sigma_clip),
            )
            scale_view = scale_2d[:, :, np.newaxis] if x.ndim == 3 else scale_2d
            np.multiply(buf_a, scale_view, out=buf_a)
            del scale_view, scale_2d
            min_thresh = np.float32(self.sigma_clip * 0.85 * sigma_frame)
            np.maximum(buf_a, min_thresh, out=buf_a)

            if x.ndim == 3:
                # Luminance-coherent RGB clipping: reject all channels at (y, x) together
                is_outlier_2d = buf_b[:, :, 0] > buf_a[:, :, 0]
                for ch in range(1, x.shape[2]):
                    is_outlier_2d |= buf_b[:, :, ch] > buf_a[:, :, ch]
                is_outlier_2d &= clip_candidates_2d
            else:
                is_outlier_2d = clip_candidates_2d & (buf_b > buf_a)

            self.last_clipped_pixels = int(np.sum(is_outlier_2d))
            valid_2d &= ~is_outlier_2d
            del is_outlier_2d

        del clip_candidates_2d

        # Vectorized West-Welford In-Place Update on valid pixels
        if np.any(valid_2d):
            valid_view = valid_2d[:, :, np.newaxis] if x.ndim == 3 else valid_2d

            np.add(self.weight_sum, eff_w, out=self.weight_sum, where=valid_2d)
            np.add(self.counts, np.uint32(1), out=self.counts, where=valid_2d)

            w_ratio = np.maximum(np.float32(1e-6), self.weight_sum)
            np.divide(eff_w, w_ratio, out=w_ratio)
            w_ratio_view = w_ratio[:, :, np.newaxis] if x.ndim == 3 else w_ratio

            # delta = x - mean (in buf_a)
            np.subtract(x, self.mean, out=buf_a)
            # mean += w_ratio * delta (using buf_b)
            np.multiply(buf_a, w_ratio_view, out=buf_b)
            np.add(self.mean, buf_b, out=self.mean, where=valid_view)
            # delta2 = x - new_mean (in buf_b)
            np.subtract(x, self.mean, out=buf_b)
            # m2 += eff_w * delta * delta2 (in buf_b)
            np.multiply(buf_b, buf_a, out=buf_b)
            np.multiply(buf_b, eff_w, out=buf_b)
            np.add(self.m2, buf_b, out=self.m2, where=valid_view)

        self.last_weight = eff_weight
        self.total_frames_processed += 1
        return self.total_frames_processed

    def get_result(self) -> np.ndarray:
        """Returns the current running weighted mean stacked image."""
        if self.mean is None:
            raise ValueError("No frames have been stacked yet.")
        return self.mean.astype(self.dtype, copy=True)

    def get_variance(self, out: Optional[np.ndarray] = None) -> np.ndarray:
        """Returns the sample variance of accumulated pixels (reduces to M2/(n-1) when w=1)."""
        if self.m2 is None or self.counts is None or self.weight_sum is None:
            raise ValueError("No frames have been stacked yet.")
        if out is None:
            var = np.zeros_like(self.m2)
        else:
            var = out
            var.fill(0)

        valid_2d = self.counts > 1
        if not np.any(valid_2d):
            return var

        eff_denom = self.counts.astype(np.float32)
        np.maximum(eff_denom, np.float32(1.0), out=eff_denom)
        np.reciprocal(eff_denom, out=eff_denom)
        np.subtract(np.float32(1.0), eff_denom, out=eff_denom)
        np.multiply(eff_denom, self.weight_sum, out=eff_denom)

        safe_valid_2d = valid_2d & (eff_denom > np.float32(1e-8))
        if self.m2.ndim == 3:
            denom_view = eff_denom[:, :, np.newaxis]
            mask_view = safe_valid_2d[:, :, np.newaxis]
        else:
            denom_view = eff_denom
            mask_view = safe_valid_2d

        np.divide(self.m2, denom_view, out=var, where=mask_view)
        return var

    def get_std(self) -> np.ndarray:
        """Returns the sample standard deviation."""
        return np.sqrt(np.maximum(0.0, self.get_variance()))

    def get_counts(self) -> np.ndarray:
        """Returns the valid sample count per pixel (2D HxW array)."""
        if self.counts is None:
            raise ValueError("No frames have been stacked yet.")
        return self.counts.copy()

    def get_memory_usage_mb(self) -> float:
        """Calculates total RAM occupied by stacker buffers in Megabytes."""
        total_bytes = 0
        for arr in (
            self.mean,
            self.m2,
            self.counts,
            self.weight_sum,
            self._scratch_a,
            self._scratch_b,
        ):
            if arr is not None:
                total_bytes += arr.nbytes
        total_bytes += sys.getsizeof(self)
        return total_bytes / (1024.0 * 1024.0)
