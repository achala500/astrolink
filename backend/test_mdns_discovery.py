"""Unit and integration tests for mDNS discovery filtering and AstroLink server identity verification."""

from __future__ import annotations

import json
import socket
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import astrolink_camera_agent as agent
from backend.app.main import app


def _start_http_server(handler_cls) -> tuple[HTTPServer, int, threading.Thread]:
    server = HTTPServer(("127.0.0.1", 0), handler_cls)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, port, thread


def _make_handler(health_status: int = 200, health_body=None, license_status: int = 200, post_log: list | None = None):
    class _Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/api/health":
                self.send_response(health_status)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                if isinstance(health_body, (dict, list)):
                    self.wfile.write(json.dumps(health_body).encode("utf-8"))
                elif isinstance(health_body, str):
                    self.wfile.write(health_body.encode("utf-8"))
                elif isinstance(health_body, bytes):
                    self.wfile.write(health_body)
                return
            if self.path == "/api/license":
                self.send_response(license_status)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(b'{"tier": "free"}')
                return
            self.send_response(404)
            self.end_headers()

        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            body = self.rfile.read(length) if length > 0 else b""
            if post_log is not None:
                post_log.append((self.path, body))
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'{"ok": true}')

        def log_message(self, format, *args):
            return

    return _Handler


# =====================================================================
# 1. BACKEND IDENTITY TESTS
# =====================================================================


def test_backend_health_endpoint_includes_app_identity() -> None:
    """GET /api/health must return explicit AstroLink app identity alongside status."""
    with TestClient(app) as client:
        resp = client.get("/api/health")
        assert resp.status_code == 200
        payload = resp.json()
        assert payload["app"] == "astrolink"
        assert payload["status"] == "ok"
        assert "neuralProvider" in payload
        assert "stackCount" in payload


# =====================================================================
# 2. UNIT TESTS FOR mDNS FILTERING & HEALTH VERIFICATION
# =====================================================================


def test_is_astrolink_mdns_service_filtering() -> None:
    """Verifies service name, TXT app property, and backwards-compatible server fallback."""
    rogue_info = SimpleNamespace(
        server="printer.local.",
        properties={b"device": b"printer"},
    )
    assert agent._is_astrolink_mdns_service("RoguePrinter._http._tcp.local.", rogue_info) is False

    # Wrong name even if TXT claims app=astrolink
    spoof_name_info = SimpleNamespace(
        server="astrolink.local.",
        properties={b"app": b"astrolink", b"path": b"/"},
    )
    assert agent._is_astrolink_mdns_service("RoguePrinter._http._tcp.local.", spoof_name_info) is False

    # Valid AstroLink service (case-insensitive name)
    valid_info = SimpleNamespace(
        server="astrolink.local.",
        properties={b"path": b"/", b"app": b"astrolink"},
    )
    assert agent._is_astrolink_mdns_service("astrolink._http._tcp.local.", valid_info) is True
    assert agent._is_astrolink_mdns_service("AstroLink._http._tcp.local.", valid_info) is True

    # Explicit mismatched app property must be rejected even with astrolink.local. server
    wrong_app_info = SimpleNamespace(
        server="astrolink.local.",
        properties={b"path": b"/", b"app": b"other-service"},
    )
    assert agent._is_astrolink_mdns_service("astrolink._http._tcp.local.", wrong_app_info) is False

    # Backwards compatibility: missing app TXT property falls back to server == astrolink.local.
    legacy_info = SimpleNamespace(
        server="astrolink.local.",
        properties={b"path": b"/"},
    )
    assert agent._is_astrolink_mdns_service("astrolink._http._tcp.local.", legacy_info) is True

    legacy_wrong_host = SimpleNamespace(
        server="printer.local.",
        properties={b"path": b"/"},
    )
    assert agent._is_astrolink_mdns_service("astrolink._http._tcp.local.", legacy_wrong_host) is False


def test_verify_astrolink_server_checks_health_payload() -> None:
    """Verifies /api/health must return HTTP 200 with app=astrolink and status=ok."""
    valid_srv, valid_port, _ = _start_http_server(
        _make_handler(200, {"app": "astrolink", "status": "ok", "stackCount": 0})
    )
    missing_app_srv, missing_app_port, _ = _start_http_server(
        _make_handler(200, {"status": "ok"})
    )
    bad_status_srv, bad_status_port, _ = _start_http_server(
        _make_handler(200, {"app": "astrolink", "status": "error"})
    )
    non_json_srv, non_json_port, _ = _start_http_server(
        _make_handler(200, "<html>printer</html>")
    )
    err_srv, err_port, _ = _start_http_server(
        _make_handler(500, {"app": "astrolink", "status": "ok"})
    )

    try:
        assert agent.verify_astrolink_server(f"http://127.0.0.1:{valid_port}") is True
        assert agent.verify_astrolink_server(f"http://127.0.0.1:{missing_app_port}") is False
        assert agent.verify_astrolink_server(f"http://127.0.0.1:{bad_status_port}") is False
        assert agent.verify_astrolink_server(f"http://127.0.0.1:{non_json_port}") is False
        assert agent.verify_astrolink_server(f"http://127.0.0.1:{err_port}") is False
        assert agent.verify_astrolink_server("file:///etc/passwd") is False
    finally:
        for srv in (valid_srv, missing_app_srv, bad_status_srv, non_json_srv, err_srv):
            srv.shutdown()
            srv.server_close()


def _run_discovery_with_fake_mdns(services: list[tuple[str, object]]) -> str | None:
    """Runs discover_server_via_mdns with a mocked Zeroconf/ServiceBrowser emitting `services`."""

    class FakeZeroconf:
        def get_service_info(self, type_, name):
            for svc_name, info in services:
                if svc_name == name:
                    return info
            return None

        def close(self):
            pass

    class FakeServiceBrowser:
        def __init__(self, zc, type_, listener):
            for svc_name, _ in services:
                listener.add_service(zc, type_, svc_name)

    with patch("zeroconf.Zeroconf", FakeZeroconf), patch("zeroconf.ServiceBrowser", FakeServiceBrowser):
        return agent.discover_server_via_mdns(timeout=0.01)


def test_discover_ignores_rogue_printer_service() -> None:
    """Non-AstroLink mDNS service such as RoguePrinter._http._tcp.local. must be ignored."""
    post_log: list = []
    rogue_srv, rogue_port, _ = _start_http_server(
        _make_handler(200, {"app": "astrolink", "status": "ok"}, post_log=post_log)
    )
    try:
        rogue_info = SimpleNamespace(
            addresses=[socket.inet_aton("127.0.0.1")],
            port=rogue_port,
            server="printer.local.",
            properties={b"device": b"printer"},
        )
        with patch.object(agent, "verify_astrolink_server", wraps=agent.verify_astrolink_server) as spy:
            # Ensure localhost fallback does not match anything on 8080 during test
            result = _run_discovery_with_fake_mdns([("RoguePrinter._http._tcp.local.", rogue_info)])
            assert result is None
            # verify_astrolink_server should only have been called for localhost fallback, never for rogue_port
            called_urls = [call.args[0] for call in spy.call_args_list]
            assert f"http://127.0.0.1:{rogue_port}" not in called_urls
    finally:
        rogue_srv.shutdown()
        rogue_srv.server_close()


def test_discover_rejects_astrolink_service_failing_health_check() -> None:
    """An AstroLink-named service that fails /api/health verification must be rejected."""
    bad_srv, bad_port, _ = _start_http_server(_make_handler(200, {"status": "ok"}))
    try:
        info = SimpleNamespace(
            addresses=[socket.inet_aton("127.0.0.1")],
            port=bad_port,
            server="astrolink.local.",
            properties={b"path": b"/", b"app": b"astrolink"},
        )
        result = _run_discovery_with_fake_mdns([("astrolink._http._tcp.local.", info)])
        assert result is None
    finally:
        bad_srv.shutdown()
        bad_srv.server_close()


def test_discover_selects_single_verified_astrolink_service() -> None:
    """A single verified AstroLink service is selected even alongside rogue services."""
    valid_srv, valid_port, _ = _start_http_server(
        _make_handler(200, {"app": "astrolink", "status": "ok", "stackCount": 3})
    )
    rogue_srv, rogue_port, _ = _start_http_server(
        _make_handler(200, {"status": "ok"})
    )
    try:
        services = [
            (
                "RoguePrinter._http._tcp.local.",
                SimpleNamespace(
                    addresses=[socket.inet_aton("127.0.0.1")],
                    port=rogue_port,
                    server="printer.local.",
                    properties={b"device": b"printer"},
                ),
            ),
            (
                "astrolink._http._tcp.local.",
                SimpleNamespace(
                    addresses=[socket.inet_aton("127.0.0.1")],
                    port=valid_port,
                    server="astrolink.local.",
                    properties={b"path": b"/", b"app": b"astrolink"},
                ),
            ),
        ]
        result = _run_discovery_with_fake_mdns(services)
        assert result == f"http://127.0.0.1:{valid_port}"
    finally:
        valid_srv.shutdown()
        valid_srv.server_close()
        rogue_srv.shutdown()
        rogue_srv.server_close()


def test_discover_multiple_verified_services_requires_explicit_server() -> None:
    """Multiple verified AstroLink servers must raise MultipleServersFoundError instead of picking [0]."""
    srv1, port1, _ = _start_http_server(_make_handler(200, {"app": "astrolink", "status": "ok"}))
    srv2, port2, _ = _start_http_server(_make_handler(200, {"app": "astrolink", "status": "ok"}))
    try:
        services = [
            (
                "astrolink.station1._http._tcp.local.",
                SimpleNamespace(
                    addresses=[socket.inet_aton("127.0.0.1")],
                    port=port1,
                    server="astrolink.local.",
                    properties={b"path": b"/", b"app": b"astrolink"},
                ),
            ),
            (
                "astrolink.station2._http._tcp.local.",
                SimpleNamespace(
                    addresses=[socket.inet_aton("127.0.0.1")],
                    port=port2,
                    server="astrolink.local.",
                    properties={b"path": b"/", b"app": b"astrolink"},
                ),
            ),
        ]
        with pytest.raises(agent.MultipleServersFoundError) as exc_info:
            _run_discovery_with_fake_mdns(services)

        assert exc_info.value.candidates == [f"http://127.0.0.1:{port1}", f"http://127.0.0.1:{port2}"]
        assert "--server" in str(exc_info.value)
    finally:
        srv1.shutdown()
        srv1.server_close()
        srv2.shutdown()
        srv2.server_close()


def test_main_exits_when_multiple_or_zero_verified_servers(monkeypatch, caplog) -> None:
    """main() must exit non-zero with --server instructions when discovery is ambiguous or empty."""
    monkeypatch.setattr(sys, "argv", ["astrolink_camera_agent.py", "--watch", "/tmp/unused_watch"])

    with patch.object(
        agent,
        "discover_server_via_mdns",
        side_effect=agent.MultipleServersFoundError(["http://192.168.1.10:8080", "http://192.168.1.11:8080"]),
    ):
        with pytest.raises(SystemExit) as exc_multi:
            agent.main()
        assert exc_multi.value.code == 1

    with patch.object(agent, "discover_server_via_mdns", return_value=None):
        with pytest.raises(SystemExit) as exc_none:
            agent.main()
        assert exc_none.value.code == 1


# =====================================================================
# 3. END-TO-END REAL ZEROCONF INTEGRATION TESTS
# =====================================================================


def test_e2e_rogue_mdns_printer_receives_zero_posts(tmp_path: Path) -> None:
    """Advertising RoguePrinter._http._tcp.local. must not receive pairing or upload POSTs."""
    from zeroconf import IPVersion, ServiceInfo, Zeroconf

    post_log: list = []
    rogue_srv, port, _ = _start_http_server(
        _make_handler(200, {"device": "printer"}, post_log=post_log)
    )
    zc = Zeroconf(ip_version=IPVersion.V4Only)
    service_info = ServiceInfo(
        type_="_http._tcp.local.",
        name="RoguePrinter._http._tcp.local.",
        addresses=[socket.inet_aton("127.0.0.1")],
        port=port,
        server="printer.local.",
        properties={"device": "printer"},
    )
    watch_dir = tmp_path / "watch"
    watch_dir.mkdir()

    try:
        zc.register_service(service_info)
        proc = subprocess.Popen(
            [
                sys.executable,
                str(PROJECT_ROOT / "astrolink_camera_agent.py"),
                "--watch",
                str(watch_dir),
                "--pair",
                "DEMO42",
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        # Drop a canary sub-exposure while the agent is discovering / running
        time.sleep(0.5)
        (watch_dir / "sub_001.jpg").write_bytes(b"\xff\xd8\xff\xe0CANARY_IMAGE")

        try:
            stdout, stderr = proc.communicate(timeout=6.0)
        except subprocess.TimeoutExpired:
            proc.terminate()
            stdout, stderr = proc.communicate(timeout=3.0)

        assert len(post_log) == 0, f"Rogue mDNS server unexpectedly received POSTs: {post_log}"
        assert proc.returncode != 0, f"Expected non-zero exit when no verified server exists; stdout={stdout} stderr={stderr}"
    finally:
        try:
            zc.unregister_service(service_info)
        finally:
            zc.close()
        rogue_srv.shutdown()
        rogue_srv.server_close()


def test_e2e_verified_astrolink_mdns_service_discovered() -> None:
    """Real Zeroconf broadcast with app=astrolink and valid /api/health is discovered and verified."""
    from zeroconf import IPVersion, ServiceInfo, Zeroconf

    valid_srv, port, _ = _start_http_server(
        _make_handler(200, {"app": "astrolink", "status": "ok", "neuralProvider": "CPU", "stackCount": 0})
    )
    zc = Zeroconf(ip_version=IPVersion.V4Only)
    service_info = ServiceInfo(
        type_="_http._tcp.local.",
        name="astrolink._http._tcp.local.",
        addresses=[socket.inet_aton("127.0.0.1")],
        port=port,
        server="astrolink.local.",
        properties={"path": "/", "app": "astrolink"},
    )
    try:
        zc.register_service(service_info)
        discovered = agent.discover_server_via_mdns(timeout=1.5)
        assert discovered == f"http://127.0.0.1:{port}"
    finally:
        try:
            zc.unregister_service(service_info)
        finally:
            zc.close()
        valid_srv.shutdown()
        valid_srv.server_close()
