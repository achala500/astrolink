"""Star alignment and geometric astrometric registration module.

Combines:
1. Cached ReferenceAnchor with sub-pixel star centroids, scale/rotation-invariant
   Triangle Asterism Hash KD-Tree (scipy.spatial.cKDTree), and ORB descriptors.
2. Fast Stage-1 geometric triangle matching + RANSAC homography.
3. Stage-2 ORB + Hamming BFMatcher fallback for dense or unusual fields.
4. Lanczos-4 sub-pixel interpolation with non-ringing clamp and footprint mask
   generation to prevent black border pixels from diluting drifted stacks.
"""

from __future__ import annotations

from dataclasses import dataclass
from itertools import combinations
from typing import Any, List, Optional, Tuple, Union

import cv2
import numpy as np
from scipy.spatial import cKDTree


class FrameRejectedError(ValueError):
    """Exception raised when an astrophotography frame fails alignment validation."""

    pass


def _extract_gray_f32(image: np.ndarray) -> np.ndarray:
    """Extracts a 2D float32 luminance image in [0, 1] scale (or raw scale)."""
    if image.ndim == 3:
        if image.shape[2] >= 3:
            f = image.astype(np.float32, copy=False)
            gray = (0.2126 * f[:, :, 0] + 0.7152 * f[:, :, 1] + 0.0722 * f[:, :, 2]).astype(np.float32)
        else:
            gray = image[:, :, 0].astype(np.float32, copy=False)
    else:
        gray = image.astype(np.float32, copy=False)
    return gray


def _extract_gray_u8(image: np.ndarray) -> np.ndarray:
    """Extracts a normalized 8-bit single-channel image for feature tracking."""
    if image.ndim == 3:
        if image.shape[2] == 3:
            gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY if image.dtype == np.uint8 else cv2.COLOR_RGB2GRAY)
        elif image.shape[2] == 4:
            gray = cv2.cvtColor(image, cv2.COLOR_BGRA2GRAY)
        else:
            gray = image[:, :, 0]
    else:
        gray = image

    if gray.dtype == np.uint8:
        return gray.copy()

    img = gray.astype(np.float32)
    p_low = float(np.percentile(img, 1))
    p_high = float(np.percentile(img, 99.8))

    if p_high <= p_low:
        p_low, p_high = float(np.min(img)), float(np.max(img))

    if p_high > p_low:
        scaled = np.clip((img - p_low) / (p_high - p_low) * 255.0, 0.0, 255.0)
        return scaled.astype(np.uint8)

    return np.zeros(gray.shape[:2], dtype=np.uint8)


def count_stars(image: np.ndarray) -> int:
    """Estimates detectable star count via background thresholding and contour analysis."""
    u8 = _extract_gray_u8(image)
    med = float(np.median(u8))
    mad = float(np.median(np.abs(u8 - med)))
    thresh_val = int(min(254, max(10, med + 3.0 * max(1.0, 1.4826 * mad))))
    _, binary = cv2.threshold(u8, thresh_val, 255, cv2.THRESH_BINARY)
    contours, _ = cv2.findContours(binary, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    stars = [c for c in contours if 3 <= cv2.contourArea(c) <= 3000]
    return len(stars)


def _extract_subpixel_centroids(gray_f32: np.ndarray, max_stars: int = 55) -> np.ndarray:
    """Extracts top sub-pixel star centroids sorted brightest first as (N, 2) float32 [x, y]."""
    h, w = gray_f32.shape[:2]
    if h < 16 or w < 16:
        return np.empty((0, 2), dtype=np.float32)

    smooth_bg = cv2.GaussianBlur(gray_f32, (25, 25), 0)
    hp = np.maximum(0.0, gray_f32 - smooth_bg)

    med = float(np.median(hp))
    mad = float(np.median(np.abs(hp - med)))
    sigma = float(max(1e-5, 1.4826 * mad))

    local_max = cv2.dilate(hp, np.ones((7, 7), dtype=np.float32))
    peaks = (hp == local_max) & (hp > med + 3.5 * sigma)
    ys, xs = np.where(peaks)

    if len(ys) == 0:
        return np.empty((0, 2), dtype=np.float32)

    candidates = sorted(
        [(float(hp[y, x]), int(y), int(x)) for y, x in zip(ys, xs) if 4 <= y < h - 4 and 4 <= x < w - 4],
        reverse=True,
    )

    centroids: List[Tuple[float, float]] = []
    win = 4
    yy_rel, xx_rel = np.mgrid[-win : win + 1, -win : win + 1]
    xx_rel_f = xx_rel.astype(np.float64)
    yy_rel_f = yy_rel.astype(np.float64)

    for _, cy, cx in candidates[:max_stars]:
        patch = hp[cy - win : cy + win + 1, cx - win : cx + win + 1].astype(np.float64)
        flux = float(np.sum(patch))
        if flux > 1e-6:
            dx = float(np.sum(xx_rel_f * patch) / flux)
            dy = float(np.sum(yy_rel_f * patch) / flux)
            centroids.append((cx + dx, cy + dy))
        else:
            centroids.append((float(cx), float(cy)))

    if not centroids:
        return np.empty((0, 2), dtype=np.float32)
    return np.asarray(centroids, dtype=np.float32)


def _build_triangle_invariants(
    centroids: np.ndarray,
    img_diag: float,
    max_stars_for_tri: int = 24,
) -> Tuple[np.ndarray, np.ndarray]:
    """Builds scale/rotation-invariant triangle ratios (L2/L1, L3/L1) and ordered vertex indices."""
    pts = centroids[:max_stars_for_tri]
    n = len(pts)
    if n < 4:
        return np.empty((0, 2), dtype=np.float32), np.empty((0, 3), dtype=np.int32)

    min_len = max(12.0, 0.03 * img_diag)
    max_len = 0.72 * img_diag

    invariants: List[Tuple[float, float]] = []
    tri_vertices: List[Tuple[int, int, int]] = []

    for i, j, k in combinations(range(n), 3):
        d_jk = float(np.hypot(*(pts[j] - pts[k])))
        d_ik = float(np.hypot(*(pts[i] - pts[k])))
        d_ij = float(np.hypot(*(pts[i] - pts[j])))

        # Associate each vertex with its opposite side length so vertex order is canonical
        sides = sorted([(d_jk, i), (d_ik, j), (d_ij, k)], reverse=True, key=lambda t: t[0])
        l1, v_opp_l1 = sides[0]
        l2, v_opp_l2 = sides[1]
        l3, v_opp_l3 = sides[2]

        if l1 < min_len or l1 > max_len or l3 < 6.0:
            continue
        # Reject near-collinear degenerate triangles
        if (l2 + l3) <= 1.04 * l1:
            continue

        ratio_21 = l2 / l1
        ratio_31 = l3 / l1
        # Avoid nearly-isosceles ambiguity
        if abs(ratio_21 - ratio_31) < 0.02 or ratio_21 > 0.98:
            continue

        invariants.append((ratio_21, ratio_31))
        tri_vertices.append((v_opp_l1, v_opp_l2, v_opp_l3))

    if not invariants:
        return np.empty((0, 2), dtype=np.float32), np.empty((0, 3), dtype=np.int32)

    return np.asarray(invariants, dtype=np.float32), np.asarray(tri_vertices, dtype=np.int32)


@dataclass
class ReferenceAnchor:
    """Cached astrometric & feature representation of the reference frame."""

    shape: Tuple[int, ...]
    gray_u8: np.ndarray
    n_stars: int
    centroids: np.ndarray
    tri_tree: Optional[cKDTree]
    tri_vertices: np.ndarray
    orb_kp: Tuple[Any, ...]
    orb_desc: Optional[np.ndarray]


def build_reference_anchor(ref_frame: np.ndarray, max_features: int = 1500) -> ReferenceAnchor:
    """Builds and caches astrometric triangle KD-tree and ORB descriptors for ref_frame."""
    gray_f32 = _extract_gray_f32(ref_frame)
    gray_u8 = _extract_gray_u8(ref_frame)
    n_stars = count_stars(gray_u8)

    h, w = gray_u8.shape[:2]
    diag = float(np.hypot(h, w))
    centroids = _extract_subpixel_centroids(gray_f32, max_stars=55)
    inv, tri_v = _build_triangle_invariants(centroids, diag, max_stars_for_tri=24)
    tree = cKDTree(inv) if len(inv) > 0 else None

    orb = cv2.ORB_create(nfeatures=max_features)
    kp_ref, desc_ref = orb.detectAndCompute(gray_u8, None)

    return ReferenceAnchor(
        shape=tuple(ref_frame.shape),
        gray_u8=gray_u8,
        n_stars=n_stars,
        centroids=centroids,
        tri_tree=tree,
        tri_vertices=tri_v,
        orb_kp=tuple(kp_ref) if kp_ref is not None else (),
        orb_desc=desc_ref,
    )


def _try_asterism_alignment(
    anchor: ReferenceAnchor,
    new_gray_f32: np.ndarray,
    min_inliers: int = 8,
) -> Optional[np.ndarray]:
    """Attempts fast geometric triangle asterism alignment returning 3x3 Homography or None."""
    if anchor.tri_tree is None or len(anchor.centroids) < 6:
        return None

    h, w = anchor.gray_u8.shape[:2]
    diag = float(np.hypot(h, w))
    new_centroids = _extract_subpixel_centroids(new_gray_f32, max_stars=55)
    if len(new_centroids) < 6:
        return None

    new_inv, new_tri_v = _build_triangle_invariants(new_centroids, diag, max_stars_for_tri=24)
    if len(new_inv) < 4:
        return None

    dists, idxs = anchor.tri_tree.query(new_inv, distance_upper_bound=0.015)

    # Vote matrix: votes[new_star_idx, ref_star_idx]
    n_new = len(new_centroids)
    n_ref = len(anchor.centroids)
    votes = np.zeros((n_new, n_ref), dtype=np.int32)

    valid_matches = np.where(np.isfinite(dists) & (idxs < len(anchor.tri_vertices)))[0]
    if len(valid_matches) < 3:
        return None

    for m_idx in valid_matches:
        ref_tri = anchor.tri_vertices[int(idxs[m_idx])]
        new_tri = new_tri_v[int(m_idx)]
        for k in range(3):
            votes[int(new_tri[k]), int(ref_tri[k])] += 1

    # Extract mutual-best / strong star pairs
    src_list: List[np.ndarray] = []
    dst_list: List[np.ndarray] = []
    used_ref: set[int] = set()

    for ni in range(n_new):
        ri = int(np.argmax(votes[ni]))
        best_votes = int(votes[ni, ri])
        if best_votes >= 2 and ri not in used_ref and int(np.argmax(votes[:, ri])) == ni:
            src_list.append(new_centroids[ni])
            dst_list.append(anchor.centroids[ri])
            used_ref.add(ri)

    if len(src_list) < max(4, min_inliers):
        return None

    src_pts = np.asarray(src_list, dtype=np.float32).reshape(-1, 1, 2)
    dst_pts = np.asarray(dst_list, dtype=np.float32).reshape(-1, 1, 2)

    H, inlier_mask = cv2.findHomography(src_pts, dst_pts, cv2.RANSAC, 3.5)
    if H is None:
        return None

    inliers = int(np.sum(inlier_mask)) if inlier_mask is not None else 0
    if inliers < min_inliers:
        return None

    # Sanity-check homography determinant (reject collapsed or inverted warps)
    det = float(np.linalg.det(H[:2, :2]))
    if not (0.5 <= abs(det) <= 2.0):
        return None

    return H


def align_frame(
    ref_frame: Union[np.ndarray, ReferenceAnchor],
    new_frame: np.ndarray,
    max_features: int = 1500,
    min_matches: int = 10,
    max_star_drop_ratio: float = 0.40,
    return_homography: bool = False,
    return_footprint: bool = False,
) -> Union[np.ndarray, Tuple[Any, ...]]:
    """Aligns new_frame to ref_frame using cached Triangle Asterisms + ORB fallback.

    Warps with Lanczos-4 sub-pixel resampling (ringing-clamped) and optionally returns
    the 3x3 homography and/or valid transformed pixel footprint mask.
    """
    anchor = (
        ref_frame
        if isinstance(ref_frame, ReferenceAnchor)
        else build_reference_anchor(ref_frame, max_features=max_features)
    )
    new_u8 = _extract_gray_u8(new_frame)
    new_f32 = _extract_gray_f32(new_frame)

    # Rejection Gate 1: Star count drop > 40% (clouds, thick fog, dew)
    n_ref_stars = anchor.n_stars
    n_new_stars = count_stars(new_u8)

    if n_ref_stars > 0:
        star_drop = (n_ref_stars - n_new_stars) / float(n_ref_stars)
        if star_drop > max_star_drop_ratio:
            raise FrameRejectedError(
                f"Frame rejected: star count dropped by {star_drop * 100:.1f}% "
                f"({n_new_stars} vs {n_ref_stars} in reference, "
                f"limit: {max_star_drop_ratio * 100:.0f}%) - cloud occlusion detected."
            )

    # Stage 1: Fast Cached Astrometric Triangle Matching
    H = _try_asterism_alignment(anchor, new_f32, min_inliers=max(6, min(min_matches, 8)))

    # Stage 2: ORB + Hamming BFMatcher fallback
    if H is None:
        kp_ref = anchor.orb_kp
        desc_ref = anchor.orb_desc
        n_ref = len(kp_ref)

        if n_ref == 0:
            raise FrameRejectedError("Reference frame contains 0 detectable star features.")

        orb = cv2.ORB_create(nfeatures=max_features)
        kp_new, desc_new = orb.detectAndCompute(new_u8, None)
        n_new = len(kp_new) if kp_new is not None else 0

        if desc_ref is None or desc_new is None or n_new == 0:
            raise FrameRejectedError(f"Insufficient descriptors found (new: {n_new}, ref: {n_ref}).")

        bf = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True)
        matches = bf.match(desc_ref, desc_new)
        matches = sorted(matches, key=lambda m: m.distance)

        if len(matches) < min_matches:
            raise FrameRejectedError(
                f"Frame rejected: only {len(matches)} star matches found (minimum required: {min_matches})."
            )

        src_pts = np.float32([kp_new[m.trainIdx].pt for m in matches]).reshape(-1, 1, 2)
        dst_pts = np.float32([kp_ref[m.queryIdx].pt for m in matches]).reshape(-1, 1, 2)

        H, inlier_mask = cv2.findHomography(src_pts, dst_pts, cv2.RANSAC, 5.0)
        if H is None:
            raise FrameRejectedError("Frame rejected: RANSAC homography estimation failed.")

        inliers = int(np.sum(inlier_mask)) if inlier_mask is not None else 0
        if inliers < min_matches:
            raise FrameRejectedError(f"Frame rejected: insufficient RANSAC inliers ({inliers} < {min_matches}).")

    h_ref, w_ref = anchor.shape[:2]

    warped = cv2.warpPerspective(
        new_frame,
        H,
        (w_ref, h_ref),
        flags=cv2.INTER_LANCZOS4,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=0,
    )

    # Clamp Lanczos-4 negative undershoot when input is bounded float or uint
    if np.issubdtype(new_frame.dtype, np.floating):
        in_min = float(np.min(new_frame))
        in_max = float(np.max(new_frame))
        if in_min >= 0.0 and in_max <= 1.0:
            warped = np.clip(warped, 0.0, 1.0).astype(new_frame.dtype, copy=False)
        else:
            warped = np.clip(warped, in_min, in_max).astype(new_frame.dtype, copy=False)

    if not return_footprint:
        if return_homography:
            return warped, H
        return warped

    # Compute valid geometric footprint mask to prevent out-of-frame zero padding in stacker
    src_h, src_w = new_frame.shape[:2]
    ones_mask = np.full((src_h, src_w), 255, dtype=np.uint8)
    warped_mask = cv2.warpPerspective(
        ones_mask,
        H,
        (w_ref, h_ref),
        flags=cv2.INTER_NEAREST,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=0,
    )
    footprint = warped_mask > 0

    if return_homography:
        return warped, H, footprint
    return warped, footprint
