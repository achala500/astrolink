"""Feedback collection system for AstroLink with Jules Autonomous Triage & Tracking.

Stores user-submitted feedback (bugs, suggestions, performance issues) in a local JSON file.
A scheduled GitHub Action reads this data, dedupes against existing GitHub Issues, creates
issues for Jules, and updates ticket status so users can track their reports in real-time.
"""

from __future__ import annotations

import base64
import binascii
import json
import logging
import os
import tempfile
import threading
import uuid
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np

logger = logging.getLogger("astrolink.feedback")

FEEDBACK_DIR = Path.home() / ".astrolink"
FEEDBACK_FILE = FEEDBACK_DIR / "feedback.json"

DEFAULT_MAX_FEEDBACK_MESSAGE_CHARS = 4000
DEFAULT_MAX_FEEDBACK_ATTACHMENTS = 5
DEFAULT_MAX_FEEDBACK_ATTACHMENT_BYTES = 5 * 1024 * 1024  # 5 MiB
DEFAULT_MAX_FEEDBACK_STORAGE_BYTES = 100 * 1024 * 1024  # 100 MiB
DEFAULT_MAX_FEEDBACK_ENTRIES = 500
MAX_CATEGORY_CHARS = 64
MAX_SEVERITY_CHARS = 32
MAX_DEVICE_INFO_CHARS = 512

ALLOWED_IMAGE_MIME_TYPES: Dict[str, str] = {
    "data:image/png": "png",
    "data:image/jpeg": "jpg",
    "data:image/jpg": "jpg",
    "data:image/webp": "webp",
}


class FeedbackValidationError(ValueError):
    """Raised when a feedback submission fails input or image validation."""


class FeedbackQuotaError(ValueError):
    """Raised when a feedback submission exceeds attachment size or disk quota limits."""


def _get_positive_int_env(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    try:
        value = int(raw.strip())
        return value if value > 0 else default
    except ValueError:
        return default


def get_max_feedback_message_chars() -> int:
    return _get_positive_int_env("ASTROLINK_MAX_FEEDBACK_MESSAGE_CHARS", DEFAULT_MAX_FEEDBACK_MESSAGE_CHARS)


def get_max_feedback_attachments() -> int:
    return _get_positive_int_env("ASTROLINK_MAX_FEEDBACK_ATTACHMENTS", DEFAULT_MAX_FEEDBACK_ATTACHMENTS)


def get_max_feedback_attachment_bytes() -> int:
    return _get_positive_int_env("ASTROLINK_MAX_FEEDBACK_ATTACHMENT_BYTES", DEFAULT_MAX_FEEDBACK_ATTACHMENT_BYTES)


def get_max_feedback_storage_bytes() -> int:
    return _get_positive_int_env("ASTROLINK_MAX_FEEDBACK_STORAGE_BYTES", DEFAULT_MAX_FEEDBACK_STORAGE_BYTES)


def get_max_feedback_entries() -> int:
    return _get_positive_int_env("ASTROLINK_MAX_FEEDBACK_ENTRIES", DEFAULT_MAX_FEEDBACK_ENTRIES)


def _detect_image_format(raw_bytes: bytes) -> Optional[str]:
    """Identifies supported raster image formats strictly from magic bytes."""
    if len(raw_bytes) >= 8 and raw_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if len(raw_bytes) >= 3 and raw_bytes.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if len(raw_bytes) >= 12 and raw_bytes[:4] == b"RIFF" and raw_bytes[8:12] == b"WEBP":
        return "webp"
    return None


def _decode_and_validate_image_data_uri(item: str, max_bytes: int, index: int) -> Tuple[bytes, str]:
    """Decodes and validates a base64 image data URI before writing anything to disk."""
    if ";base64," not in item:
        raise FeedbackValidationError(f"Attachment {index + 1} must be a valid base64 image data URI.")

    header, b64_data = item.split(";base64,", 1)
    declared_ext = ALLOWED_IMAGE_MIME_TYPES.get(header.strip().lower())
    if not declared_ext:
        raise FeedbackValidationError(
            f"Attachment {index + 1} has unsupported MIME type. Allowed: PNG, JPEG, WebP."
        )

    b64_clean = b64_data.strip()
    if not b64_clean:
        raise FeedbackValidationError(f"Attachment {index + 1} has empty image payload.")

    max_b64_len = ((max_bytes + 2) // 3) * 4
    if len(b64_clean) > max_b64_len:
        raise FeedbackQuotaError(
            f"Attachment {index + 1} exceeds maximum allowed size of {max_bytes} bytes."
        )

    try:
        raw_bytes = base64.b64decode(b64_clean, validate=True)
    except (binascii.Error, ValueError) as err:
        raise FeedbackValidationError(f"Attachment {index + 1} contains invalid base64 data.") from err

    if not raw_bytes:
        raise FeedbackValidationError(f"Attachment {index + 1} decoded to an empty payload.")
    if len(raw_bytes) > max_bytes:
        raise FeedbackQuotaError(
            f"Attachment {index + 1} exceeds maximum allowed size of {max_bytes} bytes."
        )

    detected_ext = _detect_image_format(raw_bytes)
    if detected_ext is None:
        raise FeedbackValidationError(
            f"Attachment {index + 1} is not a valid PNG, JPEG, or WebP image."
        )
    if detected_ext != declared_ext:
        raise FeedbackValidationError(
            f"Attachment {index + 1} image content does not match declared MIME type."
        )

    arr = np.frombuffer(raw_bytes, dtype=np.uint8)
    decoded = cv2.imdecode(arr, cv2.IMREAD_UNCHANGED)
    if decoded is None or decoded.size == 0 or decoded.shape[0] <= 0 or decoded.shape[1] <= 0:
        raise FeedbackValidationError(
            f"Attachment {index + 1} could not be decoded as a valid image."
        )

    return raw_bytes, detected_ext


@dataclass
class FeedbackEntry:
    """A single feedback submission from a field user."""

    id: str = field(default_factory=lambda: str(uuid.uuid4())[:8])
    timestamp: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    category: str = "general"  # bug, performance, ui, suggestion, crash
    message: str = ""
    severity: str = "medium"  # low, medium, high, critical
    device_info: Optional[str] = None
    telemetry_snapshot: Optional[Dict[str, Any]] = None
    attachments: List[str] = field(default_factory=list)  # Stored attachment URLs/paths
    status: str = "pending"  # pending, triaged, in_progress, resolved
    resolved: bool = False
    jules_issue_number: Optional[int] = None
    jules_issue_url: Optional[str] = None
    resolution_notes: Optional[str] = None
    triaged_at: Optional[str] = None

    def to_dict(self) -> dict:
        return asdict(self)


class FeedbackManager:
    """Thread-safe feedback collection, status tracking, and retrieval."""

    def __init__(self, feedback_file: Path = FEEDBACK_FILE):
        self.feedback_file = feedback_file
        self.attachments_dir = feedback_file.parent / "attachments"
        self._lock = threading.RLock()
        self._ensure_storage()

    def _ensure_storage(self):
        with self._lock:
            self.feedback_file.parent.mkdir(parents=True, exist_ok=True)
            self.attachments_dir.mkdir(parents=True, exist_ok=True)
            if not self.feedback_file.exists():
                self._write_all([])

    def _read_all(self) -> List[dict]:
        with self._lock:
            try:
                data = json.loads(self.feedback_file.read_text(encoding="utf-8"))
                return data if isinstance(data, list) else []
            except (json.JSONDecodeError, FileNotFoundError):
                return []

    def _write_all(self, entries: List[dict]):
        with self._lock:
            self.feedback_file.parent.mkdir(parents=True, exist_ok=True)
            payload = json.dumps(entries, indent=2)
            tmp_path: Optional[Path] = None
            try:
                with tempfile.NamedTemporaryFile(
                    mode="w",
                    encoding="utf-8",
                    dir=self.feedback_file.parent,
                    prefix=".feedback_",
                    suffix=".tmp",
                    delete=False,
                ) as tmp_file:
                    tmp_path = Path(tmp_file.name)
                    tmp_file.write(payload)
                    tmp_file.flush()
                    os.fsync(tmp_file.fileno())
                os.replace(tmp_path, self.feedback_file)
            except Exception:
                if tmp_path is not None:
                    try:
                        tmp_path.unlink(missing_ok=True)
                    except OSError:
                        pass
                raise

    def _attachments_storage_bytes(self) -> int:
        if not self.attachments_dir.exists():
            return 0
        total = 0
        for child in self.attachments_dir.iterdir():
            if child.is_file():
                try:
                    total += child.stat().st_size
                except OSError:
                    continue
        return total

    def _evict_entries_if_needed(self, entries: List[dict], max_entries: int) -> List[dict]:
        """Enforces max_entries by evicting oldest resolved entries first, then oldest overall."""
        if len(entries) <= max_entries:
            return entries

        evicted: List[dict] = []
        remaining = list(entries)

        # Pass 1: evict oldest resolved entries first
        if len(remaining) > max_entries:
            kept: List[dict] = []
            excess = len(remaining) - max_entries
            for entry in remaining:
                is_resolved = bool(entry.get("resolved") or entry.get("status") == "resolved")
                if excess > 0 and is_resolved:
                    evicted.append(entry)
                    excess -= 1
                else:
                    kept.append(entry)
            remaining = kept

        # Pass 2: if still over cap, evict oldest entries overall
        if len(remaining) > max_entries:
            overflow = len(remaining) - max_entries
            evicted.extend(remaining[:overflow])
            remaining = remaining[overflow:]

        # Remove unreferenced attachment files belonging to evicted entries
        referenced_urls = {
            url
            for entry in remaining
            for url in (entry.get("attachments") or [])
            if isinstance(url, str)
        }
        for entry in evicted:
            for url in entry.get("attachments") or []:
                if isinstance(url, str) and url.startswith("/api/feedback/attachment/") and url not in referenced_urls:
                    filename = url.removeprefix("/api/feedback/attachment/")
                    path = self.get_attachment_path(filename)
                    if path is not None:
                        try:
                            path.unlink(missing_ok=True)
                        except OSError:
                            pass

        return remaining

    def submit(
        self,
        category: str,
        message: str,
        severity: str = "medium",
        device_info: Optional[str] = None,
        telemetry_snapshot: Optional[Dict[str, Any]] = None,
        attachments: Optional[List[str]] = None,
    ) -> FeedbackEntry:
        """Submits a new feedback item with validated screenshot attachments and quotas."""
        if not isinstance(message, str) or not message.strip():
            raise FeedbackValidationError("Feedback message cannot be empty.")
        clean_message = message.strip()
        max_message_chars = get_max_feedback_message_chars()
        if len(clean_message) > max_message_chars:
            raise FeedbackValidationError(
                f"Feedback message exceeds maximum length of {max_message_chars} characters."
            )

        clean_category = str(category or "general").strip()[:MAX_CATEGORY_CHARS] or "general"
        clean_severity = str(severity or "medium").strip()[:MAX_SEVERITY_CHARS] or "medium"
        clean_device_info: Optional[str] = None
        if device_info is not None:
            clean_device_info = str(device_info)[:MAX_DEVICE_INFO_CHARS]

        if attachments is not None and not isinstance(attachments, list):
            raise FeedbackValidationError("Attachments must be provided as a list.")

        raw_attachments = attachments or []
        max_attachments = get_max_feedback_attachments()
        if len(raw_attachments) > max_attachments:
            raise FeedbackValidationError(
                f"Too many attachments ({len(raw_attachments)}); maximum allowed is {max_attachments}."
            )

        max_attachment_bytes = get_max_feedback_attachment_bytes()
        decoded_items: List[Tuple[Optional[bytes], str]] = []
        new_bytes_total = 0

        # Validate and decode every attachment in memory before writing any file to disk
        for idx, item in enumerate(raw_attachments):
            if not isinstance(item, str) or not item.strip():
                raise FeedbackValidationError(f"Attachment {idx + 1} must be a non-empty string.")
            if item.startswith("data:image/"):
                raw_bytes, ext = _decode_and_validate_image_data_uri(item, max_attachment_bytes, idx)
                decoded_items.append((raw_bytes, ext))
                new_bytes_total += len(raw_bytes)
            elif item.startswith("/api/feedback/attachment/"):
                rel_name = item.removeprefix("/api/feedback/attachment/")
                if not rel_name or Path(rel_name).name != rel_name or self.get_attachment_path(rel_name) is None:
                    raise FeedbackValidationError(f"Attachment {idx + 1} references an unknown attachment.")
                decoded_items.append((None, item))
            else:
                raise FeedbackValidationError(
                    f"Attachment {idx + 1} must be a valid base64 PNG, JPEG, or WebP data URI."
                )

        entry = FeedbackEntry(
            category=clean_category,
            message=clean_message,
            severity=clean_severity,
            device_info=clean_device_info,
            telemetry_snapshot=telemetry_snapshot,
            status="pending",
        )

        max_storage_bytes = get_max_feedback_storage_bytes()
        max_entries = get_max_feedback_entries()

        with self._lock:
            self.attachments_dir.mkdir(parents=True, exist_ok=True)
            current_storage_bytes = self._attachments_storage_bytes()
            if new_bytes_total > 0 and (current_storage_bytes + new_bytes_total) > max_storage_bytes:
                raise FeedbackQuotaError(
                    f"Feedback attachment storage quota exceeded ({max_storage_bytes} bytes maximum)."
                )

            saved_attachment_urls: List[str] = []
            written_paths: List[Path] = []
            try:
                for idx, (raw_bytes, ext_or_url) in enumerate(decoded_items):
                    if raw_bytes is None:
                        saved_attachment_urls.append(ext_or_url)
                        continue
                    filename = f"{entry.id}_ss_{idx + 1}.{ext_or_url}"
                    target = self.attachments_dir / filename
                    target.write_bytes(raw_bytes)
                    written_paths.append(target)
                    saved_attachment_urls.append(f"/api/feedback/attachment/{filename}")

                entry.attachments = saved_attachment_urls
                entries = self._read_all()
                entries.append(entry.to_dict())
                entries = self._evict_entries_if_needed(entries, max_entries)
                self._write_all(entries)
            except Exception:
                for path in written_paths:
                    try:
                        path.unlink(missing_ok=True)
                    except OSError:
                        pass
                raise

        logger.info(
            "Feedback submitted: [%s] %s (%s, %d attachments) — %s",
            entry.id, clean_category, clean_severity, len(entry.attachments), clean_message[:60]
        )
        return entry

    def get_attachment_path(self, filename: str) -> Optional[Path]:
        """Resolves an attachment path safely preventing path traversal."""
        safe_name = Path(filename).name
        target = self.attachments_dir / safe_name
        if target.exists() and target.is_file():
            return target
        return None

    def get_all(self, include_resolved: bool = False) -> List[dict]:
        """Returns entries, optionally including resolved ones."""
        entries = self._read_all()
        if not include_resolved:
            entries = [e for e in entries if not e.get("resolved", False)]
        return entries

    def get_by_ids(self, feedback_ids: List[str]) -> List[dict]:
        """Returns specific feedback entries for user tracking, sorted latest first."""
        id_set = set(feedback_ids)
        entries = self._read_all()
        user_entries = [e for e in entries if e.get("id") in id_set]
        # Sort newest first
        user_entries.sort(key=lambda x: x.get("timestamp", ""), reverse=True)
        return user_entries

    def get_stats(self) -> dict:
        """Returns aggregated telemetry on pending, triaged, and resolved feedback."""
        entries = self._read_all()
        pending = [e for e in entries if e.get("status") == "pending"]
        triaged = [e for e in entries if e.get("status") in ("triaged", "in_progress")]
        resolved = [e for e in entries if e.get("resolved") or e.get("status") == "resolved"]
        categories = {}
        for e in entries:
            cat = e.get("category", "general")
            categories[cat] = categories.get(cat, 0) + 1
        return {
            "total": len(entries),
            "pending": len(pending),
            "triaged": len(triaged),
            "resolved": len(resolved),
            "by_category": categories,
        }

    def update_triage_status(
        self,
        feedback_id: str,
        status: str,
        issue_number: Optional[int] = None,
        issue_url: Optional[str] = None,
        notes: Optional[str] = None,
    ) -> bool:
        """Updates triage status and attaches GitHub issue details to prevent duplicates."""
        with self._lock:
            entries = self._read_all()
            updated = False
            for e in entries:
                if e.get("id") == feedback_id:
                    e["status"] = status
                    if issue_number is not None:
                        e["jules_issue_number"] = issue_number
                    if issue_url:
                        e["jules_issue_url"] = issue_url
                    if notes:
                        e["resolution_notes"] = notes
                    if status == "resolved":
                        e["resolved"] = True
                    elif status in ("triaged", "in_progress"):
                        e["triaged_at"] = datetime.now(timezone.utc).isoformat()
                    updated = True
                    break
            if updated:
                self._write_all(entries)
            return updated

    def mark_resolved(self, feedback_id: str, issue_url: Optional[str] = None, notes: Optional[str] = None) -> bool:
        """Marks a ticket as resolved by Jules."""
        return self.update_triage_status(
            feedback_id=feedback_id,
            status="resolved",
            issue_url=issue_url,
            notes=notes,
        )

    def clear_resolved(self) -> int:
        """Cleans up resolved feedback entries from active storage."""
        with self._lock:
            entries = self._read_all()
            original_count = len(entries)
            entries = [e for e in entries if not e.get("resolved", False)]
            self._write_all(entries)
            cleared = original_count - len(entries)
        logger.info("Cleared %d resolved feedback entries", cleared)
        return cleared

    def export_for_jules(self) -> List[dict]:
        """Exports ONLY pending, un-triaged feedback formatted for Jules issue creation.

        Prevents duplicate issue creation by skipping tickets that are already triaged or resolved.
        """
        entries = self._read_all()
        # Strictly only export pending items that don't have an issue yet
        pending = [
            e for e in entries
            if e.get("status") == "pending"
            and not e.get("jules_issue_number")
            and not e.get("resolved", False)
        ]
        issues = []
        for entry in pending:
            severity_label = {
                "critical": "priority: critical",
                "high": "priority: high",
                "medium": "priority: medium",
                "low": "priority: low",
            }.get(entry.get("severity", "medium"), "priority: medium")

            category_label = {
                "bug": "bug",
                "performance": "performance",
                "ui": "ui/ux",
                "suggestion": "enhancement",
                "crash": "bug",
            }.get(entry.get("category", "general"), "feedback")

            attachments_md = ""
            if entry.get("attachments"):
                attachments_md = "\n### Attached Screenshots & Diagnostics\n"
                for idx, att in enumerate(entry.get("attachments", [])):
                    attachments_md += f"- Screenshot {idx + 1}: `{att}`\n"

            title = f"[{entry.get('category', 'feedback').upper()}] {entry.get('message', '')[:80]}"
            body = f"""## User Feedback Report (Auto-Triaged)

**Feedback ID:** `{entry.get('id')}`
**Category:** {entry.get('category', 'general')}
**Severity:** {entry.get('severity', 'medium')}
**Submitted:** {entry.get('timestamp')}
**Device:** {entry.get('device_info', 'Unknown')}

### Description
{entry.get('message', 'No description provided.')}
{attachments_md}
### Telemetry Snapshot
```json
{json.dumps(entry.get('telemetry_snapshot') or {}, indent=2)}
```

### Instructions for Jules
Analyze this feedback, identify the root cause in the codebase, implement a fix, and submit a PR:
1. **Bug/Crash**: Find and fix the root cause. Add a regression test in `backend/`.
2. **Performance**: Profile and optimize hot loops. Ensure RAM stays under 200MB.
3. **UI/UX**: Fix visual issues following Apple HIG and OLED #000000 design standards.
4. **Enhancement**: Evaluate feasibility and implement if valuable.
"""
            issues.append({
                "feedback_id": entry.get("id"),
                "title": title,
                "body": body,
                "labels": [category_label, severity_label, "jules", "auto-triage"],
            })
        return issues


# Global singleton instance
feedback_manager = FeedbackManager()
