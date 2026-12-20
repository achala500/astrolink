#!/usr/bin/env python3
"""AstroLink Standalone Camera Node & Multi-OS Field Bridge.

Run this script on ANY computer or single-board computer connected to your DSLR:
- Linux / Raspberry Pi (mounted at telescope)
- macOS (MacBook in the field)
- Windows (Field laptop or mini PC)

Functionality:
1. Auto-discovers the AstroLink Field Station over local network via mDNS (Zeroconf) or direct IP.
2. Auto-detects connected USB DSLRs/Mirrorless cameras (Canon, Nikon, Sony, Fuji, ZWO, QHY) via PTP.
3. Automatically ingests sub-exposures (RAW, FITS, TIFF, JPEG) as they are shot and streams them
   directly to the AstroLink real-time stacking engine over local Wi-Fi / Ethernet.
4. Operates 100% offline with zero cloud or browser required on the camera node.

Usage:
    python astrolink_camera_agent.py
    python astrolink_camera_agent.py --server http://192.168.1.50:8080
    python astrolink_camera_agent.py --watch D:/DCIM/100CANON
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import shutil
import socket
import subprocess  # nosec B404
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Optional

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] [AstroLink-Node] %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger("AstroLinkNode")

SUPPORTED_EXTENSIONS = {
    ".fits", ".fit", ".fts",
    ".cr2", ".cr3",
    ".nef",
    ".arw",
    ".dng",
    ".raf",
    ".orf",
    ".rw2",
    ".pef",
    ".tiff", ".tif",
    ".jpg", ".jpeg",
    ".png",
    ".webp",
}


MDNS_SERVICE_TYPE = "_http._tcp.local."
MDNS_SERVICE_NAME_PREFIX = "astrolink."
MDNS_SERVER_HOSTNAME = "astrolink.local."
ASTROLINK_APP_ID = "astrolink"


class MultipleServersFoundError(RuntimeError):
    """Raised when mDNS discovery finds more than one verified AstroLink server."""

    def __init__(self, candidates: list[str]) -> None:
        self.candidates = list(candidates)
        formatted = ", ".join(self.candidates)
        super().__init__(
            f"Multiple verified AstroLink servers discovered ({formatted}). "
            "Pass --server <URL> explicitly to choose which server to use."
        )


def _decode_mdns_properties(properties: Optional[dict]) -> dict[str, str]:
    """Normalizes Zeroconf TXT record keys and values to lowercase strings."""
    decoded: dict[str, str] = {}
    if not properties:
        return decoded
    for raw_key, raw_val in properties.items():
        if isinstance(raw_key, bytes):
            key = raw_key.decode("utf-8", errors="ignore").strip().lower()
        else:
            key = str(raw_key).strip().lower()
        if raw_val is None:
            val = ""
        elif isinstance(raw_val, bytes):
            val = raw_val.decode("utf-8", errors="ignore").strip().lower()
        else:
            val = str(raw_val).strip().lower()
        decoded[key] = val
    return decoded


def _is_astrolink_mdns_service(name: str, info) -> bool:
    """Returns True only if the mDNS service matches AstroLink naming and TXT identity."""
    if not isinstance(name, str) or not name.lower().startswith(MDNS_SERVICE_NAME_PREFIX):
        return False
    if info is None:
        return False

    props = _decode_mdns_properties(getattr(info, "properties", None))
    if "app" in props:
        return props["app"] == ASTROLINK_APP_ID

    # Backwards-compatibility fallback when TXT property `app` is omitted
    server = (getattr(info, "server", "") or "").strip().lower()
    if server and not server.endswith("."):
        server = f"{server}."
    return server == MDNS_SERVER_HOSTNAME


def verify_astrolink_server(server_url: str, timeout: float = 2.0) -> bool:
    """Verifies that server_url responds to GET /api/health with AstroLink identity fields."""
    parsed = urllib.parse.urlparse(server_url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return False

    health_url = f"{server_url.rstrip('/')}/api/health"
    req = urllib.request.Request(health_url, method="GET")
    req.add_header("Accept", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:  # nosec B310
            if resp.status != 200:
                return False
            payload = json.loads(resp.read().decode("utf-8"))
            return (
                isinstance(payload, dict)
                and payload.get("status") == "ok"
                and payload.get("app") == ASTROLINK_APP_ID
            )
    except Exception as err:
        logger.debug("Health verification failed for %s: %s", server_url, err)
        return False


def discover_server_via_mdns(timeout: float = 2.0) -> Optional[str]:
    """Discovers and verifies an AstroLink server via mDNS or verified localhost fallback."""
    candidate_urls: list[str] = []
    lock = threading.Lock()

    try:
        from zeroconf import ServiceBrowser, Zeroconf

        logger.info("Scanning local Wi-Fi network for AstroLink Station via mDNS...")
        zc = Zeroconf()

        class Listener:
            def add_service(self, zc, type_, name):
                info = zc.get_service_info(type_, name)
                if not _is_astrolink_mdns_service(name, info):
                    logger.debug("Ignoring non-AstroLink mDNS service: %s", name)
                    return
                if not info or not getattr(info, "addresses", None):
                    return
                ipv4_addrs = [addr for addr in info.addresses if len(addr) == 4]
                if not ipv4_addrs:
                    return
                ip = socket.inet_ntoa(ipv4_addrs[0])
                port = info.port
                url = f"http://{ip}:{port}"
                with lock:
                    if url not in candidate_urls:
                        candidate_urls.append(url)

            def update_service(self, zc, type_, name):
                pass

            def remove_service(self, zc, type_, name):
                pass

        try:
            ServiceBrowser(zc, MDNS_SERVICE_TYPE, Listener())
            time.sleep(timeout)
        finally:
            zc.close()
    except Exception as e:
        logger.debug("mDNS discovery error: %s", e)

    verified_urls: list[str] = []
    for url in candidate_urls:
        if verify_astrolink_server(url):
            verified_urls.append(url)
        else:
            logger.warning("Ignoring unverified mDNS candidate %s (failed /api/health identity check).", url)

    if len(verified_urls) == 1:
        return verified_urls[0]

    if len(verified_urls) > 1:
        logger.error("Multiple verified AstroLink servers found on the network:")
        for url in verified_urls:
            logger.error("  - %s", url)
        logger.error("Please re-run with --server <URL> to select one explicitly.")
        raise MultipleServersFoundError(verified_urls)

    # Verified fallback to local machine
    local_url = "http://127.0.0.1:8080"
    if verify_astrolink_server(local_url, timeout=1.0):
        return local_url

    return None


def upload_sub_exposure(server_url: str, file_path: Path, pair_code: Optional[str] = None) -> bool:
    """Uploads a raw sub-exposure to the AstroLink server via multipart POST."""
    endpoint = f"{server_url.rstrip('/')}/api/upload"
    if pair_code:
        endpoint = f"{endpoint}?pair_code={pair_code}"
    boundary = "----AstroLinkBoundary" + str(int(time.time() * 1000))

    try:
        file_bytes = file_path.read_bytes()
        filename = file_path.name

        body = (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'
            f"Content-Type: application/octet-stream\r\n\r\n"
        ).encode("utf-8") + file_bytes + f"\r\n--{boundary}--\r\n".encode("utf-8")

        req = urllib.request.Request(endpoint, data=body, method="POST")
        req.add_header("Content-Type", f"multipart/form-data; boundary={boundary}")
        req.add_header("User-Agent", "AstroLink-Camera-Node/3.0")

        with urllib.request.urlopen(req, timeout=30.0) as response:
            if response.status in (200, 201):
                logger.info("Successfully ingested [%s] (%d KB) -> Live Stacking Active", filename, len(file_bytes) // 1024)
                return True
            else:
                logger.warning("Server returned HTTP %s for %s", response.status, filename)
                return False
    except urllib.error.HTTPError as e:
        logger.error("Upload rejected: HTTP %s - %s", e.code, e.reason)
        return False
    except Exception as err:
        logger.error("Failed to connect to AstroLink server at %s: %s", endpoint, err)
        return False


def register_pair_code(server_url: str, pair_code: str) -> None:
    """Registers this camera bridge node against an active cloud/station pairing code."""
    import json

    endpoint = f"{server_url.rstrip('/')}/api/pair/join"
    payload = json.dumps({
        "code": pair_code,
        "deviceName": f"{socket.gethostname()} USB Bridge",
        "deviceKind": "usb_bridge",
    }).encode("utf-8")
    req = urllib.request.Request(endpoint, data=payload, method="POST")
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=10.0) as resp:
            if resp.status == 200:
                logger.info("Paired cleanly to AstroLink session code %s", pair_code.upper())
    except Exception as err:
        logger.warning("Could not register pairing code %s: %s", pair_code, err)


def run_gphoto2_tether(server_url: str, save_dir: Path, pair_code: Optional[str] = None) -> None:
    """Runs gphoto2 in tethered capture mode and immediately sends captured frames."""
    gphoto = shutil.which("gphoto2")
    if not gphoto:
        logger.error("gphoto2 CLI not found on PATH. Please install gphoto2 or use folder watch mode.")
        return

    logger.info("Starting gphoto2 USB tethered capture...")
    logger.info("Camera is ready! Take a photo on the camera or trigger sequence.")

    seen_files = set(save_dir.glob("*"))

    cmd = [
        gphoto,
        "--capture-tethered",
        "--keep",
    ]

    try:
        proc = subprocess.Popen(  # nosec B603
            cmd,
            cwd=str(save_dir),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )

        while proc.poll() is None:
            time.sleep(0.5)
            current_files = set(save_dir.glob("*"))
            new_files = current_files - seen_files

            for nf in sorted(new_files, key=lambda f: f.stat().st_mtime):
                if nf.suffix.lower() in SUPPORTED_EXTENSIONS:
                    time.sleep(0.3)
                    upload_sub_exposure(server_url, nf, pair_code=pair_code)
                seen_files.add(nf)

    except KeyboardInterrupt:
        logger.info("Stopping camera tether...")
        proc.terminate()


def run_folder_watch(server_url: str, watch_dir: Path, pair_code: Optional[str] = None) -> None:
    """Monitors a local folder or SD card mount for new sub-exposures."""
    logger.info("Watching directory for new sub-exposures: %s", watch_dir.resolve())
    logger.info("Ready! Any photo saved here will be streamed to the AstroLink live stack.")

    seen_files = set(watch_dir.glob("*"))

    try:
        while True:
            time.sleep(1.0)
            current_files = set(watch_dir.glob("*"))
            new_files = current_files - seen_files

            for nf in sorted(new_files, key=lambda f: f.stat().st_mtime):
                if nf.suffix.lower() in SUPPORTED_EXTENSIONS:
                    time.sleep(0.5)  # Wait for file write to complete
                    upload_sub_exposure(server_url, nf, pair_code=pair_code)
                seen_files.add(nf)
    except KeyboardInterrupt:
        logger.info("Exiting folder watch...")


def main():
    parser = argparse.ArgumentParser(
        description="AstroLink Standalone Camera Node & Multi-OS Field Bridge"
    )
    parser.add_argument(
        "--server",
        type=str,
        default=None,
        help=(
            "Explicit AstroLink Server URL (e.g. https://your-station.onrender.com or "
            "http://192.168.1.50:8080). Required when multiple servers are on the network "
            "or when connecting to older AstroLink servers without mDNS/health identity fields."
        ),
    )
    parser.add_argument(
        "--pair",
        type=str,
        default=None,
        help="6-character AstroLink session pairing code.",
    )
    parser.add_argument(
        "--watch",
        type=str,
        default=None,
        help="Directory to watch for incoming images (e.g. SD card path D:/DCIM/100CANON or N.I.N.A folder).",
    )
    parser.add_argument(
        "--tether",
        action="store_true",
        help="Force gphoto2 USB tethered capture mode.",
    )

    args = parser.parse_args()

    print("=" * 60)
    print("   AstroLink Multi-OS Camera Bridge (Cloud & Local LAN)   ")
    print("=" * 60)
    print(f"Platform: {sys.platform} ({os.name})")

    # 1. Resolve Server URL
    server_url = args.server
    if not server_url:
        try:
            server_url = discover_server_via_mdns()
        except MultipleServersFoundError as err:
            logger.error("%s", err)
            sys.exit(1)

        if not server_url:
            logger.error(
                "No verified AstroLink server found via mDNS or localhost. "
                "Start AstroLink or pass --server <URL> explicitly."
            )
            sys.exit(1)

        logger.info("Auto-discovered verified AstroLink Server at: %s", server_url)
    else:
        logger.info("Using configured server: %s", server_url)

    pair_code = args.pair.strip().upper() if args.pair else None
    if pair_code:
        register_pair_code(server_url, pair_code)

    # 2. Run Mode Selection
    if args.watch:
        watch_path = Path(args.watch)
        watch_path.mkdir(parents=True, exist_ok=True)
        run_folder_watch(server_url, watch_path, pair_code=pair_code)
    elif args.tether or shutil.which("gphoto2"):
        capture_dir = Path("./captured_sub_exposures")
        capture_dir.mkdir(parents=True, exist_ok=True)
        run_gphoto2_tether(server_url, capture_dir, pair_code=pair_code)
    else:
        capture_dir = Path("./astro_hot_folder")
        capture_dir.mkdir(parents=True, exist_ok=True)
        logger.info("No gphoto2 CLI detected. Armed in Hot-Folder Watch mode: %s", capture_dir.resolve())
        run_folder_watch(server_url, capture_dir, pair_code=pair_code)


if __name__ == "__main__":
    main()
