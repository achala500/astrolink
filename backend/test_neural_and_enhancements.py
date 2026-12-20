"""Tests for AstroLink Neural Engine, CalibrationBank, Editor, Hardware Network Discovery,
Production Zero-Simulation Intervalometer, Weighted West-Welford, and FastAPI Endpoints.
"""

from __future__ import annotations

import http.server
import io
import json
import socket
import threading
import time
import urllib.parse
from typing import Tuple

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

from backend.app.hardware.intervalometer import CameraIntervalometer
from backend.app.hardware.network_devices import (
    _alpaca_request,
    _validate_host,
    get_alpaca_mount_status,
    probe_alpaca_server,
    probe_indi_server,
    slew_alpaca_mount,
    validate_network_target,
)
from backend.app.main import app, intervalometer, session
from backend.app.pipeline.alignment import align_frame, build_reference_anchor
from backend.app.pipeline.calibration import CalibrationBank
from backend.app.pipeline.editor import (
    apply_ghs_stretch,
    apply_photographic_grading,
    apply_star_reduction,
    apply_tone_curve,
    apply_wavelet_clarity,
    compute_auto_enhance_recipe,
)
from backend.app.pipeline.gates import (
    compute_fwhm,
    compute_subframe_quality,
    inspect_star_at,
    measure_field_fwhm,
)
from backend.app.pipeline.neural import (
    AstroNeuralEngine,
    align_chromatic_channels,
    apply_scnr_color_balance,
    deconvolve_stars_rl,
    neural_engine,
)
from backend.app.pipeline.stacker import WelfordStacker


def _make_star_field_rgb(
    h: int = 256,
    w: int = 256,
    sigma_psf: float = 1.8,
    noise_std: float = 0.025,
    seed: int = 42,
    shift_x: float = 0.0,
    shift_y: float = 0.0,
) -> np.ndarray:
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    img = np.full((h, w, 3), 0.06, dtype=np.float32)

    xs = rng.uniform(25, w - 25, 35) + shift_x
    ys = rng.uniform(25, h - 25, 35) + shift_y
    fluxes = rng.uniform(0.35, 0.90, 35)

    for x0, y0, flux in zip(xs, ys, fluxes):
        psf = flux * np.exp(-((xx - x0) ** 2 + (yy - y0) ** 2) / (2.0 * sigma_psf * sigma_psf))
        img[:, :, 0] += psf * 0.95
        img[:, :, 1] += psf * 0.98
        img[:, :, 2] += psf * 1.00

    # Place a deterministic reference star right near (h/2, w/2)
    cx = (w / 2.0) + shift_x
    cy = (h / 2.0) + shift_y
    cen_psf = 0.80 * np.exp(-((xx - cx) ** 2 + (yy - cy) ** 2) / (2.0 * sigma_psf * sigma_psf))
    for c in range(3):
        img[:, :, c] += cen_psf

    if noise_std > 0:
        img += np.random.default_rng(seed + int(abs(shift_x * 13))).normal(0.0, noise_std, img.shape).astype(np.float32)

    return np.clip(img, 0.0, 1.0).astype(np.float32)


def _encode_png_bytes(rgb_f32: np.ndarray) -> bytes:
    u8 = (np.clip(rgb_f32, 0.0, 1.0) * 255.0).astype(np.uint8)
    bgr = cv2.cvtColor(u8, cv2.COLOR_RGB2BGR)
    ok, buf = cv2.imencode(".png", bgr)
    assert ok
    return buf.tobytes()


def test_onnx_neural_engine_denoises_without_star_loss() -> None:
    """AstroNeuralEngine initializes ONNX Runtime, reduces background noise, and preserves star peaks."""
    engine = AstroNeuralEngine()
    assert engine.is_accelerated is True
    assert "ONNX" in engine.provider_name or "CoreML" in engine.provider_name

    noisy = _make_star_field_rgb(h=256, w=256, sigma_psf=1.6, noise_std=0.03, seed=7)
    denoised = engine.denoise(noisy, strength=0.75)

    assert denoised.shape == noisy.shape
    assert denoised.dtype == np.float32
    assert float(denoised.min()) >= 0.0 and float(denoised.max()) <= 1.0

    bg_before = float(np.std(noisy[4:22, 4:22]))
    bg_after = float(np.std(denoised[4:22, 4:22]))
    assert bg_after < bg_before * 0.85, f"Expected background std reduction, got {bg_after:.5f} vs {bg_before:.5f}"

    star_before = float(np.max(noisy[123:134, 123:134]))
    star_after = float(np.max(denoised[123:134, 123:134]))
    assert star_after >= star_before * 0.75, f"Star peak dropped unexpectedly: {star_after:.3f} vs {star_before:.3f}"


def test_deconvolve_stars_tightens_psf_without_amplifying_bg() -> None:
    """SNR-damped Richardson-Lucy deconvolution tightens star FWHM while protecting sky background."""
    img = _make_star_field_rgb(h=256, w=256, sigma_psf=2.3, noise_std=0.008, seed=11)
    gray_before = 0.2126 * img[:, :, 0] + 0.7152 * img[:, :, 1] + 0.0722 * img[:, :, 2]
    fwhm_before = compute_fwhm(gray_before[115:142, 115:142])

    deconv = deconvolve_stars_rl(img, iterations=6)
    gray_after = 0.2126 * deconv[:, :, 0] + 0.7152 * deconv[:, :, 1] + 0.0722 * deconv[:, :, 2]
    fwhm_after = compute_fwhm(gray_after[115:142, 115:142])

    assert fwhm_after < fwhm_before, f"Expected tighter FWHM after RL deconvolution ({fwhm_after:.3f} vs {fwhm_before:.3f})"

    bg_std_before = float(np.std(gray_before[4:22, 4:22]))
    bg_std_after = float(np.std(gray_after[4:22, 4:22]))
    assert bg_std_after <= bg_std_before * 1.25


def test_scnr_and_chromatic_alignment() -> None:
    """SCNR removes green sky cast and chromatic alignment preserves shape & bounds."""
    img = _make_star_field_rgb(h=160, w=160, sigma_psf=1.6, noise_std=0.01)
    img[:, :, 1] = np.clip(img[:, :, 1] + 0.08, 0.0, 1.0)
    scnr = apply_scnr_color_balance(img, amount=0.8)
    assert float(np.median(scnr[:, :, 1])) < float(np.median(img[:, :, 1]))

    aligned = align_chromatic_channels(scnr)
    assert aligned.shape == img.shape
    assert aligned.dtype == np.float32


def test_field_fwhm_star_inspector_and_quality_score() -> None:
    """Multi-star field FWHM, radial star inspector, and photometric quality scoring produce accurate outputs."""
    img = _make_star_field_rgb(h=300, w=300, sigma_psf=1.7, noise_std=0.015, seed=99)
    gray = (0.2126 * img[:, :, 0] + 0.7152 * img[:, :, 1] + 0.0722 * img[:, :, 2]).astype(np.float32)

    med_fwhm, details = measure_field_fwhm(gray)
    assert 2.2 <= med_fwhm <= 6.0, f"Field FWHM out of physical range: {med_fwhm}"
    assert details["star_count"] >= 5
    assert len(details["zone_grid_3x3"]) == 3 and len(details["zone_grid_3x3"][0]) == 3

    cen_info = inspect_star_at(img, x=151, y=149)
    assert abs(cen_info["x"] - 150.0) <= 2.0
    assert abs(cen_info["y"] - 150.0) <= 2.0
    assert 2.0 <= cen_info["fwhm"] <= 6.5
    assert len(cen_info["radialProfile"]) == 16
    assert len(cen_info["gaussianFit"]) == 16
    assert cen_info["localSnr"] > 5.0

    q = compute_subframe_quality(gray, med_fwhm, eccentricity=0.12, star_count=30, ref_star_count=32)
    assert 0.15 <= q["weight"] <= 2.5
    assert 0.0 <= q["quality_score"] <= 100.0


def test_cached_reference_anchor_and_footprint_alignment() -> None:
    """ReferenceAnchor caches descriptors and aligns drifting subframes with footprint border masking."""
    ref_rgb = _make_star_field_rgb(h=360, w=360, sigma_psf=1.7, noise_std=0.012, seed=77, shift_x=0.0, shift_y=0.0)
    sub_rgb = _make_star_field_rgb(h=360, w=360, sigma_psf=1.7, noise_std=0.012, seed=77, shift_x=8.5, shift_y=-6.0)

    anchor = build_reference_anchor(ref_rgb)
    assert anchor.n_stars > 10
    assert len(anchor.centroids) >= 6

    warped, H, footprint = align_frame(anchor, sub_rgb, return_homography=True, return_footprint=True)
    assert warped.shape == ref_rgb.shape
    assert H.shape == (3, 3)
    assert footprint.dtype == bool
    assert footprint.shape == ref_rgb.shape[:2]
    assert np.sum(~footprint) > 0


def test_weighted_west_welford_coherent_rgb_clipping() -> None:
    """Weighted WelfordStacker uses West recurrence, clips coherent RGB outliers, and respects footprint."""
    stacker = WelfordStacker(sigma_clip=2.5, min_samples_for_clip=3)
    rng = np.random.default_rng(123)

    for idx in range(5):
        frame = np.full((80, 80, 3), 0.2, dtype=np.float32) + rng.normal(0.0, 0.004, (80, 80, 3)).astype(np.float32)
        footprint = np.ones((80, 80), dtype=bool)
        if idx == 4:
            frame[40, 40, 0] = 0.99
            footprint[:5, :] = False
        stacker.add_frame(frame, weight=1.5 if idx < 2 else 0.8, footprint=footprint)

    assert stacker.get_memory_usage_mb() < 200.0
    assert stacker.last_clipped_pixels >= 1
    res = stacker.get_result()
    assert abs(float(res[40, 40, 0]) - 0.2) < 0.05
    assert abs(float(np.mean(res[:5, :, :])) - 0.2) < 0.03


def test_calibration_bank_math_and_ram_ceiling() -> None:
    """CalibrationBank subtracts Darks/Bias cleanly, divides normalized Flats, and respects <200MB RAM."""
    bank = CalibrationBank()
    dark = np.full((128, 128, 3), 0.10, dtype=np.float32)
    flat = np.full((128, 128, 3), 0.80, dtype=np.float32)
    # Vignetted corner at half illumination in flat frame
    flat[:16, :16, :] = 0.40
    bank.add_frame("dark", dark)
    bank.add_frame("flat", flat)

    light = np.full((128, 128, 3), 0.50, dtype=np.float32)
    light[:16, :16, :] = 0.30  # 0.10 dark + 0.20 signal (vignetted 50%) -> calibrated signal should restore to 0.40!
    cal = bank.calibrate_light(light)

    assert abs(float(np.mean(cal[64:, 64:, :])) - 0.40) < 0.02
    assert abs(float(np.mean(cal[:16, :16, :])) - 0.40) < 0.02
    assert bank.get_status()["darkCount"] == 1
    assert bank.get_status()["flatCount"] == 1
    assert bank.get_memory_usage_mb() < 200.0

    cleared = bank.clear("dark")
    assert cleared["darkCount"] == 0 and cleared["flatCount"] == 1


def test_photographic_editor_pipeline_functions() -> None:
    """Verifies GHS stretch, PCHIP curve, star reduction, wavelet clarity, grading, and Auto-Enhance."""
    img = _make_star_field_rgb(h=120, w=120, sigma_psf=1.8, noise_std=0.015, seed=5)
    ghs_u8 = apply_ghs_stretch(img, stretch_d=3.5, local_b=1.5, symmetry_sp=0.12)
    assert ghs_u8.dtype == np.uint8 and ghs_u8.shape == img.shape

    shrunk = apply_star_reduction(img, amount=0.6)
    assert float(np.sum(shrunk)) <= float(np.sum(img)) + 1.0

    sharpened = apply_wavelet_clarity(img, sharpen=0.5, clarity=0.25)
    assert sharpened.shape == img.shape and sharpened.dtype == np.float32

    curved = apply_tone_curve(img, [[0.0, 0.0], [0.5, 0.7], [1.0, 1.0]])
    assert float(np.mean(curved)) > float(np.mean(img))

    graded = apply_photographic_grading(
        ghs_u8,
        {"palette": "hoo", "rotateQuarter": 1, "cropRect": [0.1, 0.1, 0.8, 0.8]},
    )
    assert graded.dtype == np.uint8
    assert graded.shape[0] < 120 and graded.shape[1] < 120

    recipe = compute_auto_enhance_recipe(img)
    assert "asinhBeta" in recipe and "denoiseStrength" in recipe and "vibrance" in recipe


def test_production_intervalometer_never_fabricates_frames() -> None:
    """In production mode (simulate=False), intervalometer stays in standby and never generates synthetic frames."""
    captured = []
    interv = CameraIntervalometer(
        on_frame_captured=lambda data, fname, exp: captured.append(fname),
        simulate=False,
    )
    assert interv.connect() is True
    # Note: In CI/dev VM without USB DSLR, mode must be folder_watch (never simulate)
    if interv.camera_mode == "folder_watch":
        started = interv.start_sequence(exposure_seconds=0.1, frame_count=3, delay_seconds=2.0)
        assert started is True
        time.sleep(0.45)
        interv.stop_sequence()
        assert len(captured) == 0, "Production intervalometer must NEVER inject fake/simulated frames!"
    interv.disconnect()


def test_network_hardware_alpaca_and_indi_probes(monkeypatch: pytest.MonkeyPatch) -> None:
    """Verifies ASCOM Alpaca HTTP JSON probe/mount slew and INDI TCP XML probe using loopback mocks."""
    with pytest.raises(ValueError):
        _validate_host("127.0.0.1/badpath")

    # 1. Local Mock ASCOM Alpaca HTTP Server
    slew_calls = []

    class MockAlpacaHandler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format: str, *args) -> None:
            return

        def do_GET(self) -> None:
            path = urllib.parse.urlparse(self.path).path
            routes = {
                "/management/apiversions": {"Value": [1]},
                "/management/v1/configureddevices": {
                    "Value": [{"DeviceName": "EQ6-R Pro Mount", "DeviceType": "Telescope", "DeviceNumber": 0, "UniqueID": "alp-1"}]
                },
                "/api/v1/telescope/0/rightascension": {"Value": 5.588, "ErrorNumber": 0},
                "/api/v1/telescope/0/declination": {"Value": -5.391, "ErrorNumber": 0},
                "/api/v1/telescope/0/altitude": {"Value": 48.2, "ErrorNumber": 0},
                "/api/v1/telescope/0/azimuth": {"Value": 165.0, "ErrorNumber": 0},
                "/api/v1/telescope/0/tracking": {"Value": True, "ErrorNumber": 0},
                "/api/v1/telescope/0/slewing": {"Value": False, "ErrorNumber": 0},
            }
            payload = routes.get(path, {"ErrorNumber": 404})
            body = json.dumps(payload).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(body)

        def do_PUT(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            raw_form = self.rfile.read(length).decode("utf-8")
            slew_calls.append(urllib.parse.parse_qs(raw_form))
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"ErrorNumber":0}')

    alpaca_srv = http.server.HTTPServer(("127.0.0.1", 0), MockAlpacaHandler)
    alpaca_port = alpaca_srv.server_address[1]
    t_alp = threading.Thread(target=alpaca_srv.serve_forever, daemon=True)
    t_alp.start()

    # 2. Local Mock INDI TCP Socket Server
    indi_sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    indi_sock.bind(("127.0.0.1", 0))
    indi_sock.listen(1)
    indi_port = indi_sock.getsockname()[1]

    def _indi_worker() -> None:
        conn, _ = indi_sock.accept()
        with conn:
            conn.recv(1024)
            conn.sendall(b'<defSwitchVector device="ZWO CCD ASI294MC Pro" name="CONNECTION"/>\n<defNumberVector device="EQMod Mount" name="EQUATORIAL_EOD_COORD"/>\n')

    t_indi = threading.Thread(target=_indi_worker, daemon=True)
    t_indi.start()

    monkeypatch.setenv("ASTROLINK_ALLOWED_HARDWARE_CIDRS", "127.0.0.1/32")
    monkeypatch.setenv("ASTROLINK_ALLOWED_HARDWARE_PORTS", f"{alpaca_port},{indi_port}")

    try:
        alp_probe = probe_alpaca_server("127.0.0.1", port=alpaca_port)
        assert alp_probe["reachable"] is True
        assert alp_probe["devices"][0]["name"] == "EQ6-R Pro Mount"

        mount_st = get_alpaca_mount_status("127.0.0.1", port=alpaca_port, device_num=0)
        assert mount_st["connected"] is True
        assert mount_st["raHours"] == pytest.approx(5.588, abs=0.01)

        slew_res = slew_alpaca_mount("127.0.0.1", port=alpaca_port, ra_hours=12.5, dec_deg=41.2, device_num=0)
        assert slew_res["status"] == "slewing"
        assert len(slew_calls) == 1

        indi_probe = probe_indi_server("127.0.0.1", port=indi_port)
        assert indi_probe["reachable"] is True
        names = [d["name"] for d in indi_probe["devices"]]
        assert "ZWO CCD ASI294MC Pro" in names
        assert "EQMod Mount" in names
    finally:
        alpaca_srv.shutdown()
        alpaca_srv.server_close()
        indi_sock.close()


def test_real_world_api_endpoints_calibration_pairing_and_exports() -> None:
    """Validates health check, calibration upload, pairing, reprocess, auto-enhance, exports, and removal of simulation."""
    with TestClient(app) as client:
        session.reset()
        session.calibration.clear("all")

        # 0. Health & absence of fake simulation endpoint
        health = client.get("/api/health")
        assert health.status_code == 200
        assert health.json()["status"] == "ok"

        no_sim = client.post("/api/simulate/burst", json={"target": "orion"})
        assert no_sim.status_code in (404, 405)

        # 1. Pairing Code lifecycle
        pair_create = client.post("/api/pair/create", json={"targetName": "M42"})
        assert pair_create.status_code == 200
        pair_code = pair_create.json()["code"]
        assert len(pair_code) == 6

        pair_join = client.post("/api/pair/join", json={"code": pair_code, "deviceName": "iPhone 15 Pro", "deviceKind": "phone"})
        assert pair_join.status_code == 200
        assert pair_join.json()["devices"][0]["name"] == "iPhone 15 Pro"

        # 2. Calibration Bank Upload & Status
        dark_bytes = _encode_png_bytes(np.full((240, 240, 3), 0.02, dtype=np.float32))
        cal_up = client.post("/api/calibration/upload", params={"frame_type": "dark"}, files={"file": ("dark_1.png", dark_bytes, "image/png")})
        assert cal_up.status_code == 200
        assert cal_up.json()["calibration"]["darkCount"] == 1

        # 3. Upload real sub-exposures (two slightly drifted fields)
        ref_rgb = _make_star_field_rgb(h=240, w=240, sigma_psf=1.7, noise_std=0.015, seed=31, shift_x=0.0, shift_y=0.0)
        sub_rgb = _make_star_field_rgb(h=240, w=240, sigma_psf=1.7, noise_std=0.015, seed=31, shift_x=4.0, shift_y=-3.0)
        for idx, arr in enumerate((ref_rgb, sub_rgb)):
            raw_bytes = _encode_png_bytes(arr)
            r = client.post(
                "/api/upload",
                params={"pair_code": pair_code, "device_name": "iPhone 15 Pro"},
                files={"file": (f"sub_{idx}.png", raw_bytes, "image/png")},
            )
            assert r.status_code == 200, r.text

        # 4. Save Metadata -> check FITS headers include OBJECT / FOCALLEN / RA / DEC
        meta_resp = client.post("/api/session/metadata", json={"objectName": "M42 Orion", "raHours": 5.588, "decDeg": -5.391, "focalLengthMm": 135.0})
        assert meta_resp.status_code == 200

        # 5. Auto-Enhance & Non-Destructive GHS Reprocess
        auto_resp = client.post("/api/auto-enhance")
        assert auto_resp.status_code == 200
        assert auto_resp.json()["preview"].startswith("data:image/webp;base64,")

        reproc = client.post("/api/reprocess", json={
            "stretchMode": "ghs",
            "ghsD": 3.8,
            "starReduction": 0.25,
            "waveletSharpen": 0.2,
            "contrast": 0.15,
            "toneCurve": [[0.0, 0.0], [0.5, 0.65], [1.0, 1.0]],
        })
        assert reproc.status_code == 200
        assert reproc.json()["telemetry"]["neuralProvider"] == neural_engine.provider_name

        # 6. Scientific 32-bit FITS & Graded JPEG Export
        fits_resp = client.get("/api/export", params={"format": "fits"})
        assert fits_resp.status_code == 200
        from astropy.io import fits
        with io.BytesIO(fits_resp.content) as buf:
            with fits.open(buf) as hdul:
                hdr = hdul[0].header
                assert hdr["STACKCNT"] == 2
                assert hdr["OBJECT"] == "M42 Orion"
                assert float(hdr["FOCALLEN"]) == pytest.approx(135.0, abs=0.2)

        jpg_resp = client.get("/api/export", params={"format": "jpeg", "processed": True})
        assert jpg_resp.status_code == 200
        assert jpg_resp.headers["content-type"] == "image/jpeg"

        # 7. Download Camera Agent endpoint & Reference Preview & Star PSF
        agent_resp = client.get("/api/download/camera-agent")
        assert agent_resp.status_code == 200
        assert b"AstroLink" in agent_resp.content

        ref_resp = client.get("/api/preview/reference")
        assert ref_resp.status_code == 200

        inspect_resp = client.get("/api/inspect/star", params={"x": 120, "y": 120})
        assert inspect_resp.status_code == 200
        assert "fwhm" in inspect_resp.json()

        # Cleanup
        session.calibration.clear("all")
        intervalometer.stop_sequence()


def test_network_hardware_blocks_disallowed_ip_ranges(monkeypatch: pytest.MonkeyPatch) -> None:
    """Verifies link-local, metadata, unspecified, multicast, reserved, IPv4-mapped IPv6, and cloud-blocked IPs raise ValueError."""
    monkeypatch.delenv("ASTROLINK_ALLOWED_HARDWARE_CIDRS", raising=False)
    monkeypatch.delenv("ASTROLINK_ALLOWED_HARDWARE_PORTS", raising=False)
    monkeypatch.delenv("ASTROLINK_CLOUD_MODE", raising=False)
    monkeypatch.delenv("ASTROLINK_ENABLE_NETWORK_HARDWARE", raising=False)

    always_blocked = [
        "169.254.169.254",
        "fe80::1",
        "0.0.0.0",
        "::",
        "224.0.0.1",
        "240.0.0.1",
        "::ffff:169.254.169.254",
    ]
    for bad_host in always_blocked:
        with pytest.raises(ValueError):
            probe_alpaca_server(bad_host, port=11111)
        with pytest.raises(ValueError):
            get_alpaca_mount_status(bad_host, port=11111)
        with pytest.raises(ValueError):
            slew_alpaca_mount(bad_host, port=11111, ra_hours=5.0, dec_deg=10.0)
        with pytest.raises(ValueError):
            probe_indi_server(bad_host, port=7624)

    # Local field-station mode still allows RFC1918 LAN observatory devices on standard ports
    lan_target = validate_network_target("192.168.1.50", 11111, protocol="alpaca")
    assert lan_target.resolved_ip == "192.168.1.50"
    indi_target = validate_network_target("192.168.1.50", 7624, protocol="indi")
    assert indi_target.resolved_ip == "192.168.1.50"

    # Cloud mode blocks loopback and private RFC1918/ULA addresses by default
    monkeypatch.setenv("ASTROLINK_CLOUD_MODE", "true")
    cloud_blocked = [
        "127.0.0.1",
        "::1",
        "::ffff:127.0.0.1",
        "10.0.0.5",
        "172.16.0.10",
        "192.168.1.50",
        "fd00::1",
    ]
    for bad_host in cloud_blocked:
        with pytest.raises(ValueError):
            probe_alpaca_server(bad_host, port=11111)
        with pytest.raises(ValueError):
            get_alpaca_mount_status(bad_host, port=11111)
        with pytest.raises(ValueError):
            slew_alpaca_mount(bad_host, port=11111, ra_hours=5.0, dec_deg=10.0)
        with pytest.raises(ValueError):
            probe_indi_server(bad_host, port=7624)

    # Explicit allowlist permits matching range in cloud mode, while rejecting non-matching and metadata IPs
    monkeypatch.setenv("ASTROLINK_ALLOWED_HARDWARE_CIDRS", "192.168.1.0/24")
    allowed_target = validate_network_target("192.168.1.50", 11111, protocol="alpaca")
    assert allowed_target.resolved_ip == "192.168.1.50"
    with pytest.raises(ValueError):
        validate_network_target("10.0.0.5", 11111, protocol="alpaca")
    with pytest.raises(ValueError):
        validate_network_target("169.254.169.254", 11111, protocol="alpaca")


def test_network_hardware_port_allowlist_dns_pinning_and_error_sanitization(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verifies default port restrictions, single-lookup DNS pinning with Host header, and error sanitization."""
    monkeypatch.delenv("ASTROLINK_ALLOWED_HARDWARE_CIDRS", raising=False)
    monkeypatch.delenv("ASTROLINK_ALLOWED_HARDWARE_PORTS", raising=False)
    monkeypatch.delenv("ASTROLINK_CLOUD_MODE", raising=False)
    monkeypatch.delenv("ASTROLINK_ENABLE_NETWORK_HARDWARE", raising=False)

    # Disallowed ports rejected by default
    with pytest.raises(ValueError):
        probe_alpaca_server("127.0.0.1", port=8080)
    with pytest.raises(ValueError):
        probe_indi_server("127.0.0.1", port=22)

    real_getaddrinfo = socket.getaddrinfo

    # DNS failure returns generic ValueError without leaking internal resolver error text
    def _failing_getaddrinfo(*args, **kwargs):
        raise socket.gaierror(socket.EAI_NONAME, "internal-resolver-secret.corp NXDOMAIN")

    monkeypatch.setattr(socket, "getaddrinfo", _failing_getaddrinfo)
    with pytest.raises(ValueError) as exc_info:
        probe_alpaca_server("nonexistent.invalid", port=11111)
    assert "internal-resolver-secret" not in str(exc_info.value)

    # Mock server that checks Host header and returns an HTTP 500 with sensitive body
    seen_hosts = []

    class InspectingHandler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format: str, *args) -> None:
            return

        def do_GET(self) -> None:
            seen_hosts.append(self.headers.get("Host"))
            if self.path == "/secret-error":
                self.send_response(500)
                self.send_header("Content-Type", "text/plain")
                self.end_headers()
                self.wfile.write(b"SECRET_INTERNAL_TOKEN=sk-live-99999")
                return
            self.send_response(500)
            self.send_header("Content-Type", "text/plain")
            self.end_headers()
            self.wfile.write(b"SENSITIVE_BACKEND_STACKTRACE_LEAK")

    srv = http.server.HTTPServer(("127.0.0.1", 0), InspectingHandler)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()

    hostname_lookups = 0
    connect_hosts = []

    def _pinned_getaddrinfo(host, p, *args, **kwargs):
        nonlocal hostname_lookups
        if host == "observatory.local":
            hostname_lookups += 1
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", int(p)))]
        connect_hosts.append(host)
        return real_getaddrinfo(host, p, *args, **kwargs)

    monkeypatch.setattr(socket, "getaddrinfo", _pinned_getaddrinfo)
    monkeypatch.setenv("ASTROLINK_ALLOWED_HARDWARE_CIDRS", "127.0.0.1/32")
    monkeypatch.setenv("ASTROLINK_ALLOWED_HARDWARE_PORTS", str(port))

    try:
        # _alpaca_request must not leak raw response body and must pin connection to resolved IP
        with pytest.raises(RuntimeError) as req_exc:
            _alpaca_request("observatory.local", port, "GET", "/secret-error")
        assert "SECRET_INTERNAL_TOKEN" not in str(req_exc.value)
        assert "500" in str(req_exc.value)
        assert hostname_lookups == 1
        assert connect_hosts[-1] == "127.0.0.1"
        assert seen_hosts[-1] == f"observatory.local:{port}"

        # probe_alpaca_server resolves once and returns sanitized error without leaking body
        probe_res = probe_alpaca_server("observatory.local", port=port)
        assert probe_res["reachable"] is False
        assert "SENSITIVE_BACKEND_STACKTRACE_LEAK" not in str(probe_res["error"])
        assert hostname_lookups == 2
        assert connect_hosts[-1] == "127.0.0.1"
    finally:
        srv.shutdown()
        srv.server_close()


def test_network_hardware_routes_cloud_gating_and_active_mount_revalidation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verifies hardware routes return 403 when disabled in cloud mode and re-validate active_mount."""
    monkeypatch.setenv("ASTROLINK_ENABLE_NETWORK_HARDWARE", "false")
    with TestClient(app) as client:
        session.reset()
        assert client.post("/api/hardware/probe-network", json={"host": "127.0.0.1", "port": 11111}).status_code == 403
        assert client.post("/api/hardware/mount/connect", json={"host": "127.0.0.1", "port": 11111}).status_code == 403
        assert client.get("/api/hardware/mount/status").status_code == 403
        assert client.post("/api/hardware/mount/slew", json={"raHours": 5.0, "decDeg": 10.0}).status_code == 403

    monkeypatch.setenv("ASTROLINK_ENABLE_NETWORK_HARDWARE", "true")
    monkeypatch.delenv("ASTROLINK_CLOUD_MODE", raising=False)
    monkeypatch.delenv("ASTROLINK_ALLOWED_HARDWARE_CIDRS", raising=False)
    monkeypatch.delenv("ASTROLINK_ALLOWED_HARDWARE_PORTS", raising=False)
    with TestClient(app) as client:
        session.reset()
        # Simulate a stale or tampered active_mount pointing at cloud metadata
        session.active_mount = {"host": "169.254.169.254", "port": 11111, "deviceNumber": 0}
        status_resp = client.get("/api/hardware/mount/status")
        assert status_resp.status_code == 400
        slew_resp = client.post("/api/hardware/mount/slew", json={"raHours": 5.0, "decDeg": 10.0})
        assert slew_resp.status_code == 400

        # Simulate a disallowed port on active_mount
        session.active_mount = {"host": "127.0.0.1", "port": 8080, "deviceNumber": 0}
        assert client.get("/api/hardware/mount/status").status_code == 400
        assert client.post("/api/hardware/mount/slew", json={"raHours": 5.0, "decDeg": 10.0}).status_code == 400
        session.active_mount = None

