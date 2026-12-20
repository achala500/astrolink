"""Streaming astrophotography stacker using West's weighted Welford algorithm.

Provides constant-memory (O(1) in frame count, <200MB) streaming accumulation of sub-exposures
with photometric quality weighting, luminance-coherent RGB 2.5-sigma outlier rejection,
satellite streak mask exclusion, and warped border footprint masking.
"""

from __future__ import annotations

import logging
import os
import sys
import tempfile
from pathlib import Path
from typing import Optional, Tuple, Union

import numpy as np

logger = logging.getLogger("astrolink.stacker")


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
        self.counts = np.zeros(shape, dtype=np.uint32)
        self.weight_sum = np.zeros(shape[:2], dtype=np.float32)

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

        if self.mean is None or self.counts is None or self.m2 is None or self.weight_sum is None:
            self._init_buffers(x.shape)

        if self.mean is None or self.counts is None or self.m2 is None or self.weight_sum is None:
            raise RuntimeError("Stacker internal state buffers were not initialized correctly.")

        # Build 2D spatial inclusion mask (excluding satellite masks & outside-footprint padding)
        h, w = x.shape[:2]
        valid_2d = np.ones((h, w), dtype=bool)
        if mask is not None:
            if mask.ndim == 3:
                valid_2d &= ~np.any(mask.astype(bool), axis=2)
            else:
                valid_2d &= ~mask.astype(bool)
        if footprint is not None:
            valid_2d &= footprint.astype(bool)

        valid = np.repeat(valid_2d[:, :, np.newaxis], x.shape[2], axis=2) if x.ndim == 3 else valid_2d

        # 2.5-Sigma Clipping for pixels with sufficient history
        self.last_clipped_pixels = 0
        counts_2d = self.counts[:, :, 0] if x.ndim == 3 else self.counts
        clip_candidates_2d = (counts_2d >= self.min_samples_for_clip) & valid_2d

        if np.any(clip_candidates_2d):
            var = self.get_variance()
            std = np.sqrt(np.maximum(0.0, var))

            diff = np.abs(x - self.mean)
            med_diff = float(np.median(diff))
            sigma_frame = max(1e-4, 1.4826 * float(np.median(np.abs(diff - med_diff))))

            # Account for small-sample Student-t variance underestimation when n < 8
            c_float = self.counts.astype(np.float32)
            dof_scale = np.where(c_float < 8.0, 1.35, 1.0).astype(np.float32)
            threshold = np.maximum(
                self.sigma_clip * dof_scale * std,
                self.sigma_clip * 0.85 * sigma_frame,
            )

            if x.ndim == 3:
                # Luminance-coherent RGB clipping: reject all channels at (y, x) together
                is_outlier_2d = clip_candidates_2d & np.any(diff > threshold, axis=2)
                self.last_clipped_pixels = int(np.sum(is_outlier_2d))
                valid_2d &= ~is_outlier_2d
                valid = np.repeat(valid_2d[:, :, np.newaxis], x.shape[2], axis=2)
            else:
                is_outlier_2d = clip_candidates_2d & (diff > threshold)
                self.last_clipped_pixels = int(np.sum(is_outlier_2d))
                valid_2d &= ~is_outlier_2d
                valid = valid_2d

        # Vectorized West-Welford In-Place Update on valid pixels
        if np.any(valid_2d):
            new_w_sum = self.weight_sum + eff_weight
            w_expanded = new_w_sum[:, :, np.newaxis] if x.ndim == 3 else new_w_sum

            delta = x - self.mean
            new_mean = self.mean + (eff_weight / np.maximum(1e-6, w_expanded)) * delta
            delta2 = x - new_mean
            new_m2 = self.m2 + eff_weight * delta * delta2

            np.copyto(self.mean, new_mean.astype(self.dtype, copy=False), where=valid)
            np.copyto(self.m2, new_m2.astype(self.dtype, copy=False), where=valid)
            np.copyto(self.counts, self.counts + 1, where=valid)
            np.copyto(self.weight_sum, new_w_sum.astype(np.float32, copy=False), where=valid_2d)

        self.last_weight = eff_weight
        self.total_frames_processed += 1
        return self.total_frames_processed

    def get_result(self) -> np.ndarray:
        """Returns the current running weighted mean stacked image."""
        if self.mean is None:
            raise ValueError("No frames have been stacked yet.")
        return self.mean.astype(self.dtype, copy=True)

    def get_variance(self) -> np.ndarray:
        """Returns the sample variance of accumulated pixels (reduces to M2/(n-1) when w=1)."""
        if self.m2 is None or self.counts is None or self.weight_sum is None:
            raise ValueError("No frames have been stacked yet.")
        var = np.zeros_like(self.m2)
        valid = self.counts > 1
        w_expanded = (
            np.repeat(self.weight_sum[:, :, np.newaxis], self.m2.shape[2], axis=2)
            if self.m2.ndim == 3
            else self.weight_sum
        )
        c_f = np.maximum(1.0, self.counts.astype(np.float64))
        eff_denom = w_expanded.astype(np.float64) * ((c_f - 1.0) / c_f)
        safe_valid = valid & (eff_denom > 1e-8)
        var[safe_valid] = (self.m2[safe_valid] / eff_denom[safe_valid]).astype(self.dtype)
        return var

    def get_std(self) -> np.ndarray:
        """Returns the sample standard deviation."""
        return np.sqrt(np.maximum(0.0, self.get_variance()))

    def get_counts(self) -> np.ndarray:
        """Returns the valid sample count per pixel."""
        if self.counts is None:
            raise ValueError("No frames have been stacked yet.")
        return self.counts.copy()

    def get_memory_usage_mb(self) -> float:
        """Calculates total RAM occupied by stacker buffers in Megabytes."""
        total_bytes = 0
        for arr in (self.mean, self.m2, self.counts, self.weight_sum):
            if arr is not None:
                total_bytes += arr.nbytes
        total_bytes += sys.getsizeof(self)
        return total_bytes / (1024.0 * 1024.0)

    def save_checkpoint(self, path: Union[str, Path]) -> Path:
        """Atomically serializes Welford buffers and counters directly to disk without duplicating arrays."""
        if (
            self.mean is None
            or self.m2 is None
            or self.counts is None
            or self.weight_sum is None
            or self.total_frames_processed <= 0
        ):
            raise ValueError("Cannot save checkpoint before any frames have been stacked.")

        target = Path(path)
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
                # Stream buffers directly into uncompressed npz to avoid extra RAM copies
                np.savez(
                    tmp_file,
                    mean=self.mean,
                    m2=self.m2,
                    counts=self.counts,
                    weight_sum=self.weight_sum,
                    total_frames_processed=np.array([self.total_frames_processed], dtype=np.int64),
                    sigma_clip=np.array([self.sigma_clip], dtype=np.float64),
                    min_samples_for_clip=np.array([self.min_samples_for_clip], dtype=np.int64),
                    last_clipped_pixels=np.array([self.last_clipped_pixels], dtype=np.int64),
                    last_weight=np.array([self.last_weight], dtype=np.float64),
                )
                tmp_file.flush()
                os.fsync(tmp_file.fileno())

            os.replace(str(tmp_path), str(target))
            tmp_path = None
            return target
        finally:
            if tmp_path is not None and tmp_path.exists():
                try:
                    tmp_path.unlink()
                except OSError as exc:
                    logger.debug("Failed to clean up temporary checkpoint %s: %s", tmp_path, exc)

    def load_checkpoint(self, path: Union[str, Path]) -> int:
        """Loads Welford buffers and counters from an atomic checkpoint file."""
        source = Path(path)
        if not source.is_file():
            raise FileNotFoundError(f"Checkpoint file not found: {source}")

        required = ("mean", "m2", "counts", "weight_sum", "total_frames_processed")
        with np.load(source, allow_pickle=False) as data:
            for key in required:
                if key not in data.files:
                    raise ValueError(f"Corrupt checkpoint: missing required key '{key}'.")

            mean = np.array(data["mean"], dtype=self.dtype, copy=True)
            m2 = np.array(data["m2"], dtype=self.dtype, copy=True)
            counts = np.array(data["counts"], dtype=np.uint32, copy=True)
            weight_sum = np.array(data["weight_sum"], dtype=np.float32, copy=True)

            if mean.shape != m2.shape or mean.shape != counts.shape or weight_sum.shape != mean.shape[:2]:
                raise ValueError(
                    f"Corrupt checkpoint: mismatched buffer shapes mean={mean.shape}, "
                    f"m2={m2.shape}, counts={counts.shape}, weight_sum={weight_sum.shape}."
                )

            total_frames = int(np.asarray(data["total_frames_processed"]).ravel()[0])
            if total_frames < 0:
                raise ValueError(f"Corrupt checkpoint: invalid total_frames_processed={total_frames}.")

            sigma_clip = (
                float(np.asarray(data["sigma_clip"]).ravel()[0])
                if "sigma_clip" in data.files
                else self.sigma_clip
            )
            min_samples = (
                int(np.asarray(data["min_samples_for_clip"]).ravel()[0])
                if "min_samples_for_clip" in data.files
                else self.min_samples_for_clip
            )
            last_clipped = (
                int(np.asarray(data["last_clipped_pixels"]).ravel()[0])
                if "last_clipped_pixels" in data.files
                else 0
            )
            last_weight = (
                float(np.asarray(data["last_weight"]).ravel()[0])
                if "last_weight" in data.files
                else 1.0
            )

        self.shape = tuple(mean.shape)
        self.mean = mean
        self.m2 = m2
        self.counts = counts
        self.weight_sum = weight_sum
        self.total_frames_processed = total_frames
        self.sigma_clip = sigma_clip
        self.min_samples_for_clip = min_samples
        self.last_clipped_pixels = last_clipped
        self.last_weight = last_weight
        return self.total_frames_processed
