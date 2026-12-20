"""Secure local disk storage utilities for AstroLink auto-save and calibration persistence.

Provides:
- Configurable storage root (`ASTROLINK_STORAGE_ROOT`, default `~/.astrolink/storage`).
- Strict filename and target-name sanitization blocking path traversal (`..`, null bytes,
  absolute path overrides, and directory escape).
- Atomic write helpers using same-directory temporary files + `os.replace()` to prevent
  corrupted checkpoints or FITS masters on power loss.
"""

from __future__ import annotations

import json
import logging
import os
import re
import tempfile
from pathlib import Path
from typing import Any, Dict, Optional, Union

logger = logging.getLogger("astrolink.storage")

_SAFE_SEGMENT_RE = re.compile(r"[^A-Za-z0-9._-]+")
_WINDOWS_DRIVE_RE = re.compile(r"^[A-Za-z]:")


def get_storage_root(override: Optional[Union[str, Path]] = None) -> Path:
    """Returns the resolved local storage root directory, creating it if needed."""
    raw = str(override) if override is not None else os.environ.get("ASTROLINK_STORAGE_ROOT", "")
    if "\x00" in raw:
        raise ValueError("Storage root path contains null byte.")
    if raw.strip():
        root = Path(raw.strip()).expanduser().resolve()
    else:
        root = (Path.home() / ".astrolink" / "storage").resolve()
    root.mkdir(parents=True, exist_ok=True)
    return root


def _validate_raw_path_part(part: str) -> None:
    """Rejects null bytes, traversal segments, and absolute path overrides."""
    if "\x00" in part:
        raise ValueError("Path contains null byte.")
    if part.startswith("/") or part.startswith("\\") or _WINDOWS_DRIVE_RE.match(part):
        raise ValueError(f"Absolute path override is not allowed: {part!r}")
    normalized = part.replace("\\", "/")
    segments = [seg for seg in normalized.split("/") if seg]
    if any(seg == ".." for seg in segments):
        raise ValueError(f"Path traversal ('..') is not allowed: {part!r}")


def safe_resolve(root: Path, *parts: str) -> Path:
    """Safely resolves relative path parts inside `root`, raising ValueError on escape."""
    base = root.resolve()
    current = base
    for raw_part in parts:
        part_str = str(raw_part)
        _validate_raw_path_part(part_str)
        # Split on forward/back slashes so nested relative paths work cleanly
        sub_parts = [s for s in part_str.replace("\\", "/").split("/") if s and s != "."]
        for sub in sub_parts:
            current = current / sub
    resolved = current.resolve()
    try:
        resolved.relative_to(base)
    except ValueError as exc:
        raise ValueError(f"Resolved path escapes storage root: {resolved}") from exc
    return resolved


def sanitize_target_name(name: Optional[str], fallback: str = "unnamed_target", max_len: int = 64) -> str:
    """Sanitizes an observing target name into a safe filesystem folder/file prefix."""
    raw = str(name or "").strip()
    if "\x00" in raw:
        raise ValueError("Target name contains null byte.")
    if not raw:
        return fallback
    # Strip traversal tokens and path separators before slugifying
    cleaned = raw.replace("..", "_").replace("/", "_").replace("\\", "_")
    cleaned = _SAFE_SEGMENT_RE.sub("_", cleaned)
    cleaned = re.sub(r"_+", "_", cleaned).strip("._-")
    if not cleaned:
        return fallback
    return cleaned[:max_len]


def sanitize_filename(filename: Optional[str], fallback: str = "subframe.bin", max_len: int = 96) -> str:
    """Sanitizes an incoming frame filename to a safe basename without path traversal."""
    raw = str(filename or "").strip()
    if "\x00" in raw:
        raise ValueError("Filename contains null byte.")
    if not raw:
        return fallback
    # Extract basename across both POSIX and Windows separators
    base = raw.replace("\\", "/").split("/")[-1]
    if not base or base in (".", "..") or ".." in base:
        base = base.replace("..", "")
    stem, dot, ext = base.rpartition(".")
    if not dot:
        stem, ext = base, ""
    safe_stem = _SAFE_SEGMENT_RE.sub("_", stem).strip("._-")
    safe_ext = re.sub(r"[^A-Za-z0-9]+", "", ext)[:12].lower()
    if not safe_stem:
        fb_stem, _, fb_ext = fallback.rpartition(".")
        safe_stem = fb_stem or "subframe"
        if not safe_ext:
            safe_ext = fb_ext
    max_stem_len = max(8, max_len - (len(safe_ext) + 1 if safe_ext else 0))
    safe_stem = safe_stem[:max_stem_len]
    return f"{safe_stem}.{safe_ext}" if safe_ext else safe_stem


def atomic_write_bytes(target: Path, data: bytes) -> Path:
    """Atomically writes raw bytes to `target` using a same-directory temp file + os.replace."""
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
            tmp_file.write(data)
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
                logger.debug("Could not remove temp file %s: %s", tmp_path, exc)


def atomic_write_json(target: Path, payload: Dict[str, Any]) -> Path:
    """Atomically writes a JSON object to `target`."""
    encoded = json.dumps(payload, indent=2, sort_keys=False).encode("utf-8")
    return atomic_write_bytes(target, encoded)
