"""Tests for upload byte limits, ASGI body size guard, and feedback storage quotas."""

from __future__ import annotations

import asyncio
import base64
import concurrent.futures
import json
import sys
from pathlib import Path
from typing import List

import cv2
import httpx
import numpy as np
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import backend.app.main as main_module
from backend.app.feedback import FeedbackManager
from backend.app.main import app, read_upload_with_limit


def _make_valid_image_bytes(fmt: str = "png", width: int = 32, height: int = 32) -> bytes:
    """Generates a small valid PNG, JPEG, or WebP image."""
    img = np.zeros((height, width, 3), dtype=np.uint8)
    img[:, :, 1] = 180
    img[4:12, 4:12, 2] = 255
    ext = f".{fmt.lower()}"
    ok, encoded = cv2.imencode(ext, img)
    assert ok, f"Failed to encode test image as {fmt}"
    return encoded.tobytes()


def _make_image_data_uri(fmt: str = "png", width: int = 32, height: int = 32) -> str:
    mime = "jpeg" if fmt.lower() in ("jpg", "jpeg") else fmt.lower()
    raw = _make_valid_image_bytes(fmt=fmt, width=width, height=height)
    return f"data:image/{mime};base64,{base64.b64encode(raw).decode('ascii')}"


@pytest.fixture()
def isolated_feedback_manager(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> FeedbackManager:
    """Provides an isolated FeedbackManager backed by tmp_path and patches it into main."""
    manager = FeedbackManager(feedback_file=tmp_path / "feedback.json")
    monkeypatch.setattr(main_module, "feedback_manager", manager)
    return manager


@pytest.fixture(scope="module")
def client() -> TestClient:
    with TestClient(app) as test_client:
        yield test_client


# =====================================================================
# 1. CHUNKED UPLOAD READER HELPER TESTS
# =====================================================================


class _ChunkedMockUploadFile:
    """Mock UploadFile that tracks chunk reads to verify early abort."""

    def __init__(self, chunks: List[bytes], size: int | None = None):
        self._chunks = list(chunks)
        self.size = size
        self.read_calls = 0

    async def read(self, size: int = -1) -> bytes:
        self.read_calls += 1
        if not self._chunks:
            return b""
        chunk = self._chunks.pop(0)
        if size > 0 and len(chunk) > size:
            self._chunks.insert(0, chunk[size:])
            return chunk[:size]
        return chunk


def test_read_upload_with_limit_stops_reading_immediately() -> None:
    """Verifies read_upload_with_limit aborts with HTTP 413 as soon as bytes exceed limit."""
    # 10 chunks of 1024 bytes each = 10 KiB total, limit = 2500 bytes
    mock_file = _ChunkedMockUploadFile([b"a" * 1024 for _ in range(10)])

    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(read_upload_with_limit(mock_file, max_bytes=2500, chunk_size=1024))

    assert exc_info.value.status_code == 413
    # Should have stopped after 3 reads (1024 + 1024 + 453 = 2501 > 2500), never reading all 10 chunks
    assert mock_file.read_calls == 3
    assert len(mock_file._chunks) >= 7


def test_read_upload_with_limit_fast_fails_on_file_size() -> None:
    """Verifies read_upload_with_limit rejects immediately when UploadFile.size exceeds limit."""
    mock_file = _ChunkedMockUploadFile([b"x" * 1024], size=10_000)

    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(read_upload_with_limit(mock_file, max_bytes=4096, chunk_size=1024))

    assert exc_info.value.status_code == 413
    assert mock_file.read_calls == 0


def test_read_upload_with_limit_reads_exact_limit() -> None:
    """Verifies payloads equal to the configured byte limit are accepted."""
    mock_file = _ChunkedMockUploadFile([b"a" * 1000, b"b" * 500])
    result = asyncio.run(read_upload_with_limit(mock_file, max_bytes=1500, chunk_size=1024))
    assert len(result) == 1500
    assert result == b"a" * 1000 + b"b" * 500


# =====================================================================
# 2. UPLOAD & ASGI REQUEST SIZE LIMIT MIDDLEWARE TESTS
# =====================================================================


def test_upload_frame_rejects_oversized_file_with_413(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """POST /api/upload returns HTTP 413 when file exceeds ASTROLINK_MAX_UPLOAD_BYTES."""
    monkeypatch.setenv("ASTROLINK_MAX_UPLOAD_BYTES", "2048")
    oversized = b"\x00" * 4096

    resp = client.post(
        "/api/upload",
        files={"file": ("oversized.fits", oversized, "application/octet-stream")},
    )
    assert resp.status_code == 413


def test_upload_calibration_rejects_oversized_file_with_413(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """POST /api/calibration/upload returns HTTP 413 when file exceeds ASTROLINK_MAX_UPLOAD_BYTES."""
    monkeypatch.setenv("ASTROLINK_MAX_UPLOAD_BYTES", "2048")
    oversized = b"\x00" * 4096

    resp = client.post(
        "/api/calibration/upload",
        params={"frame_type": "dark"},
        files={"file": ("oversized_dark.fits", oversized, "application/octet-stream")},
    )
    assert resp.status_code == 413


def test_middleware_rejects_oversized_content_length_fast(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """ASGI middleware rejects oversized Content-Length on JSON and upload routes with HTTP 413."""
    monkeypatch.setenv("ASTROLINK_MAX_BODY_BYTES", "512")

    resp = client.post(
        "/api/session/metadata",
        content=b'{"target": "' + b"A" * 1024 + b'"}',
        headers={"Content-Type": "application/json"},
    )
    assert resp.status_code == 413


def test_middleware_rejects_oversized_chunked_body_without_content_length(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """ASGI middleware enforces streaming limit even when Content-Length is omitted (chunked)."""
    monkeypatch.setenv("ASTROLINK_MAX_BODY_BYTES", "256")

    async def _send_chunked():
        async def body_stream():
            yield b'{"target": "'
            yield b"X" * 512
            yield b'"}'

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as ac:
            return await ac.post(
                "/api/session/metadata",
                content=body_stream(),
                headers={"Content-Type": "application/json"},
            )

    resp = asyncio.run(_send_chunked())
    assert resp.status_code == 413


def test_middleware_rejects_oversized_feedback_body(
    client: TestClient,
    isolated_feedback_manager: FeedbackManager,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """ASGI middleware enforces ASTROLINK_MAX_FEEDBACK_BODY_BYTES on /api/feedback."""
    monkeypatch.setenv("ASTROLINK_MAX_FEEDBACK_BODY_BYTES", "1024")
    payload = {
        "category": "bug",
        "severity": "low",
        "message": "A" * 2048,
        "attachments": [],
    }
    resp = client.post("/api/feedback", json=payload)
    assert resp.status_code == 413
    assert list(isolated_feedback_manager.attachments_dir.iterdir()) == []


# =====================================================================
# 3. FEEDBACK VALIDATION, IMAGE VERIFICATION & QUOTA TESTS
# =====================================================================


def test_feedback_rejects_25_inert_non_image_attachments_writes_zero_files(
    client: TestClient, isolated_feedback_manager: FeedbackManager
) -> None:
    """Acceptance check: 25 inert data-URI attachments return HTTP 400 and write zero files."""
    marker = b"BOUNDARY_CHECK_INERT_NON_IMAGE_DATA"
    data_uri = f"data:image/png;base64,{base64.b64encode(marker).decode('ascii')}"
    payload = {
        "category": "bug",
        "severity": "low",
        "message": "Boundary check",
        "attachments": [data_uri] * 25,
    }

    resp = client.post("/api/feedback", json=payload)
    assert resp.status_code in (400, 413, 422)
    assert list(isolated_feedback_manager.attachments_dir.iterdir()) == []
    assert isolated_feedback_manager.get_all(include_resolved=True) == []


def test_feedback_rejects_single_non_image_attachment_and_writes_zero_files(
    client: TestClient, isolated_feedback_manager: FeedbackManager
) -> None:
    """Non-image bytes claiming to be data:image/png are rejected with HTTP 400."""
    marker = b"NOT_A_REAL_PNG_FILE_AT_ALL"
    data_uri = f"data:image/png;base64,{base64.b64encode(marker).decode('ascii')}"

    resp = client.post(
        "/api/feedback",
        json={"category": "bug", "severity": "low", "message": "Fake png", "attachments": [data_uri]},
    )
    assert resp.status_code == 400
    assert list(isolated_feedback_manager.attachments_dir.iterdir()) == []


def test_feedback_rejects_mime_mismatch_and_mixed_invalid_attachments_atomically(
    client: TestClient, isolated_feedback_manager: FeedbackManager
) -> None:
    """If any attachment fails validation, zero files are written (including earlier valid ones)."""
    valid_png = _make_image_data_uri("png")
    jpeg_bytes = _make_valid_image_bytes("jpg")
    mismatched_uri = f"data:image/png;base64,{base64.b64encode(jpeg_bytes).decode('ascii')}"

    resp = client.post(
        "/api/feedback",
        json={
            "category": "bug",
            "severity": "medium",
            "message": "Mixed valid and mismatched",
            "attachments": [valid_png, mismatched_uri],
        },
    )
    assert resp.status_code == 400
    assert list(isolated_feedback_manager.attachments_dir.iterdir()) == []


def test_feedback_rejects_oversized_message(
    client: TestClient,
    isolated_feedback_manager: FeedbackManager,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Feedback messages exceeding ASTROLINK_MAX_FEEDBACK_MESSAGE_CHARS return HTTP 400."""
    monkeypatch.setenv("ASTROLINK_MAX_FEEDBACK_MESSAGE_CHARS", "50")
    resp = client.post(
        "/api/feedback",
        json={"category": "bug", "severity": "low", "message": "x" * 51},
    )
    assert resp.status_code == 400
    assert isolated_feedback_manager.get_all(include_resolved=True) == []


def test_feedback_rejects_too_many_valid_attachments(
    client: TestClient,
    isolated_feedback_manager: FeedbackManager,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Exceeding ASTROLINK_MAX_FEEDBACK_ATTACHMENTS returns HTTP 400 and writes zero files."""
    monkeypatch.setenv("ASTROLINK_MAX_FEEDBACK_ATTACHMENTS", "2")
    valid_png = _make_image_data_uri("png")
    resp = client.post(
        "/api/feedback",
        json={
            "category": "ui",
            "severity": "low",
            "message": "Three screenshots",
            "attachments": [valid_png, valid_png, valid_png],
        },
    )
    assert resp.status_code == 400
    assert list(isolated_feedback_manager.attachments_dir.iterdir()) == []


def test_feedback_rejects_oversized_single_attachment_with_413(
    client: TestClient,
    isolated_feedback_manager: FeedbackManager,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Exceeding ASTROLINK_MAX_FEEDBACK_ATTACHMENT_BYTES returns HTTP 413 and writes zero files."""
    monkeypatch.setenv("ASTROLINK_MAX_FEEDBACK_ATTACHMENT_BYTES", "128")
    monkeypatch.setenv("ASTROLINK_MAX_FEEDBACK_BODY_BYTES", "1048576")
    large_png = _make_image_data_uri("png", width=128, height=128)
    resp = client.post(
        "/api/feedback",
        json={
            "category": "bug",
            "severity": "high",
            "message": "Large screenshot",
            "attachments": [large_png],
        },
    )
    assert resp.status_code == 413
    assert list(isolated_feedback_manager.attachments_dir.iterdir()) == []


def test_feedback_enforces_total_attachments_disk_quota(
    client: TestClient,
    isolated_feedback_manager: FeedbackManager,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Exceeding ASTROLINK_MAX_FEEDBACK_STORAGE_BYTES returns HTTP 413 and writes zero new files."""
    png_bytes = _make_valid_image_bytes("png", width=64, height=64)
    png_uri = f"data:image/png;base64,{base64.b64encode(png_bytes).decode('ascii')}"
    # Allow room for 1 image, not 2
    quota = int(len(png_bytes) * 1.5)
    monkeypatch.setenv("ASTROLINK_MAX_FEEDBACK_STORAGE_BYTES", str(quota))

    resp1 = client.post(
        "/api/feedback",
        json={"category": "bug", "severity": "low", "message": "First ok", "attachments": [png_uri]},
    )
    assert resp1.status_code == 200
    files_after_first = list(isolated_feedback_manager.attachments_dir.iterdir())
    assert len(files_after_first) == 1

    resp2 = client.post(
        "/api/feedback",
        json={"category": "bug", "severity": "low", "message": "Second over quota", "attachments": [png_uri]},
    )
    assert resp2.status_code == 413
    assert list(isolated_feedback_manager.attachments_dir.iterdir()) == files_after_first


def test_feedback_accepts_valid_png_jpeg_webp_and_serves_attachments(
    client: TestClient, isolated_feedback_manager: FeedbackManager
) -> None:
    """Valid PNG, JPEG, and WebP screenshots save and serve cleanly."""
    attachments = [
        _make_image_data_uri("png"),
        _make_image_data_uri("jpg"),
        _make_image_data_uri("webp"),
    ]
    resp = client.post(
        "/api/feedback",
        json={
            "category": "ui",
            "severity": "medium",
            "message": "Valid screenshots attached",
            "attachments": attachments,
        },
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "submitted"
    assert body["attachments_count"] == 3
    assert len(body["attachments"]) == 3

    for url in body["attachments"]:
        fetch_resp = client.get(url)
        assert fetch_resp.status_code == 200
        assert len(fetch_resp.content) > 0


# =====================================================================
# 4. CONCURRENCY & EVICTION POLICY TESTS
# =====================================================================


def test_concurrent_feedback_submissions_do_not_corrupt_or_drop_entries(
    client: TestClient, isolated_feedback_manager: FeedbackManager
) -> None:
    """Concurrent POST /api/feedback calls preserve all entries in valid JSON."""
    total_requests = 20

    def _submit(i: int) -> int:
        r = client.post(
            "/api/feedback",
            json={
                "category": "performance",
                "severity": "low",
                "message": f"Concurrent report #{i}",
                "attachments": [],
            },
        )
        return r.status_code

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        statuses = list(pool.map(_submit, range(total_requests)))

    assert all(code == 200 for code in statuses), statuses

    # Verify feedback.json is valid JSON and has every single entry
    raw_entries = json.loads(isolated_feedback_manager.feedback_file.read_text(encoding="utf-8"))
    assert len(raw_entries) == total_requests
    messages = {entry["message"] for entry in raw_entries}
    assert len(messages) == total_requests


def test_feedback_evicts_oldest_resolved_first_and_cleans_attachments(
    isolated_feedback_manager: FeedbackManager, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Enforces ASTROLINK_MAX_FEEDBACK_ENTRIES by evicting oldest resolved entries first."""
    monkeypatch.setenv("ASTROLINK_MAX_FEEDBACK_ENTRIES", "3")
    png_uri = _make_image_data_uri("png")

    e1 = isolated_feedback_manager.submit("bug", "Pending 1")
    e2 = isolated_feedback_manager.submit("bug", "Resolved 2", attachments=[png_uri])
    isolated_feedback_manager.mark_resolved(e2.id)
    e3 = isolated_feedback_manager.submit("bug", "Pending 3")

    assert len(list(isolated_feedback_manager.attachments_dir.iterdir())) == 1

    # Adding a 4th entry should evict e2 (oldest resolved) rather than e1 (older but pending)
    e4 = isolated_feedback_manager.submit("bug", "Pending 4")
    remaining_ids = [e["id"] for e in isolated_feedback_manager.get_all(include_resolved=True)]
    assert remaining_ids == [e1.id, e3.id, e4.id]
    # Evicted entry's attachment file should also be cleaned up
    assert list(isolated_feedback_manager.attachments_dir.iterdir()) == []

    # Adding a 5th entry with no resolved entries left should evict oldest pending (e1)
    e5 = isolated_feedback_manager.submit("bug", "Pending 5")
    remaining_ids = [e["id"] for e in isolated_feedback_manager.get_all(include_resolved=True)]
    assert remaining_ids == [e3.id, e4.id, e5.id]
