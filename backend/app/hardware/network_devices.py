"""Real network hardware discovery & telescope control (ASCOM Alpaca & INDI).

Uses Python's built-in http.client and socket modules to probe observatory hardware
over LAN / Wi-Fi without external dependencies or shell subprocesses.
"""

from __future__ import annotations

import http.client
import json
import logging
import re
import socket
import urllib.parse
from typing import Any, Dict, List

logger = logging.getLogger("astrolink.network_devices")

_HOST_PATTERN = re.compile(r"^[A-Za-z0-9.\-:\[\]]{1,253}$")


def _validate_host(host: str) -> str:
    """Validates and normalizes a hostname or IP literal without scheme/path injection."""
    clean = str(host or "").strip()
    if not clean or any(c in clean for c in ("/", "\\", "@", "?", "#", " ", "\n", "\r")):
        raise ValueError("Invalid host format. Provide hostname or IP address only.")
    if not _HOST_PATTERN.match(clean):
        raise ValueError("Host contains unsupported characters.")
    return clean


def _alpaca_request(
    host: str,
    port: int,
    method: str,
    path: str,
    use_tls: bool = False,
    timeout: float = 2.5,
    form_body: Dict[str, Any] | None = None,
) -> Dict[str, Any]:
    """Executes an HTTP/HTTPS request against an ASCOM Alpaca endpoint cleanly."""
    clean_host = _validate_host(host)
    port_num = int(port)
    if not (1 <= port_num <= 65535):
        raise ValueError("Port must be between 1 and 65535.")

    conn_cls = http.client.HTTPSConnection if use_tls else http.client.HTTPConnection
    conn = conn_cls(clean_host, port_num, timeout=float(timeout))
    try:
        headers: Dict[str, str] = {"Accept": "application/json"}
        body_str: str | None = None
        if form_body is not None:
            headers["Content-Type"] = "application/x-www-form-urlencoded"
            body_str = urllib.parse.urlencode(form_body)
        conn.request(method, path, body=body_str, headers=headers)
        resp = conn.getresponse()
        raw = resp.read(262144).decode("utf-8", errors="replace")
        if resp.status >= 400:
            raise RuntimeError(f"HTTP {resp.status}: {raw[:160]}")
        parsed = json.loads(raw) if raw.strip() else {}
        return parsed if isinstance(parsed, dict) else {"Value": parsed}
    finally:
        conn.close()


def probe_alpaca_server(
    host: str,
    port: int = 11111,
    use_tls: bool = False,
    timeout: float = 2.5,
) -> Dict[str, Any]:
    """Queries an ASCOM Alpaca server for supported API versions and configured devices."""
    clean_host = _validate_host(host)
    try:
        ver_payload = _alpaca_request(
            clean_host, port, "GET", "/management/apiversions", use_tls=use_tls, timeout=timeout
        )
        dev_payload = _alpaca_request(
            clean_host, port, "GET", "/management/v1/configureddevices", use_tls=use_tls, timeout=timeout
        )
        raw_devices = dev_payload.get("Value") or []
        devices: List[Dict[str, Any]] = []
        if isinstance(raw_devices, list):
            for dev in raw_devices:
                if isinstance(dev, dict):
                    devices.append(
                        {
                            "name": str(dev.get("DeviceName", "Alpaca Device")),
                            "type": str(dev.get("DeviceType", "Unknown")),
                            "deviceNumber": int(dev.get("DeviceNumber", 0)),
                            "uniqueId": str(dev.get("UniqueID", "")),
                        }
                    )
        return {
            "reachable": True,
            "protocol": "alpaca",
            "host": clean_host,
            "port": int(port),
            "useTls": bool(use_tls),
            "apiVersions": ver_payload.get("Value") or [1],
            "devices": devices,
            "error": None,
        }
    except Exception as exc:
        logger.debug("Alpaca probe failed for %s:%s: %s", clean_host, port, exc)
        return {
            "reachable": False,
            "protocol": "alpaca",
            "host": clean_host,
            "port": int(port),
            "useTls": bool(use_tls),
            "apiVersions": [],
            "devices": [],
            "error": str(exc),
        }


def get_alpaca_mount_status(
    host: str,
    port: int = 11111,
    device_num: int = 0,
    use_tls: bool = False,
    timeout: float = 2.5,
) -> Dict[str, Any]:
    """Reads live Equatorial/AltAz coordinates and tracking state from an Alpaca telescope."""
    clean_host = _validate_host(host)
    dev_idx = int(device_num)

    def _get_val(prop: str, default: Any = None) -> Any:
        try:
            res = _alpaca_request(
                clean_host,
                port,
                "GET",
                f"/api/v1/telescope/{dev_idx}/{prop}?ClientID=1&ClientTransactionID=1",
                use_tls=use_tls,
                timeout=timeout,
            )
            if int(res.get("ErrorNumber", 0) or 0) != 0:
                return default
            return res.get("Value", default)
        except Exception as err:
            logger.debug("Alpaca mount property %s failed: %s", prop, err)
            return default

    ra = _get_val("rightascension")
    dec = _get_val("declination")
    alt = _get_val("altitude")
    az = _get_val("azimuth")
    tracking = bool(_get_val("tracking", False))
    slewing = bool(_get_val("slewing", False))

    return {
        "connected": ra is not None and dec is not None,
        "host": clean_host,
        "port": int(port),
        "deviceNumber": dev_idx,
        "raHours": round(float(ra), 4) if ra is not None else None,
        "decDeg": round(float(dec), 4) if dec is not None else None,
        "altitudeDeg": round(float(alt), 2) if alt is not None else None,
        "azimuthDeg": round(float(az), 2) if az is not None else None,
        "tracking": tracking,
        "slewing": slewing,
    }


def slew_alpaca_mount(
    host: str,
    port: int,
    ra_hours: float,
    dec_deg: float,
    device_num: int = 0,
    use_tls: bool = False,
    timeout: float = 3.0,
) -> Dict[str, Any]:
    """Commands an ASCOM Alpaca telescope to slew asynchronously to J2000/JNow RA/Dec."""
    clean_host = _validate_host(host)
    dev_idx = int(device_num)
    if not (0.0 <= float(ra_hours) <= 24.0):
        raise ValueError("Right Ascension must be between 0.0 and 24.0 hours.")
    if not (-90.0 <= float(dec_deg) <= 90.0):
        raise ValueError("Declination must be between -90.0 and +90.0 degrees.")

    res = _alpaca_request(
        clean_host,
        port,
        "PUT",
        f"/api/v1/telescope/{dev_idx}/slewtocoordinatesasync",
        use_tls=use_tls,
        timeout=timeout,
        form_body={
            "RightAscension": round(float(ra_hours), 6),
            "Declination": round(float(dec_deg), 6),
            "ClientID": 1,
            "ClientTransactionID": 2,
        },
    )
    err_num = int(res.get("ErrorNumber", 0) or 0)
    if err_num != 0:
        raise RuntimeError(res.get("ErrorMessage") or f"Alpaca slew error {err_num}")

    return {
        "status": "slewing",
        "raHours": round(float(ra_hours), 4),
        "decDeg": round(float(dec_deg), 4),
    }


def probe_indi_server(host: str, port: int = 7624, timeout: float = 2.0) -> Dict[str, Any]:
    """Queries an INDI server (Raspberry Pi / Astroberry / Stellarmate) for registered devices."""
    clean_host = _validate_host(host)
    port_num = int(port)
    if not (1 <= port_num <= 65535):
        raise ValueError("Port must be between 1 and 65535.")

    try:
        chunks: List[str] = []
        with socket.create_connection((clean_host, port_num), timeout=float(timeout)) as sock:
            sock.settimeout(0.45)
            sock.sendall(b'<getProperties version="1.7"/>\n')
            for _ in range(8):
                try:
                    data = sock.recv(8192)
                    if not data:
                        break
                    chunks.append(data.decode("utf-8", errors="ignore"))
                except socket.timeout:
                    if chunks:
                        break

        raw_xml = "".join(chunks)
        seen: List[str] = []
        for dev_name in re.findall(r'device="([^"]{1,80})"', raw_xml):
            if dev_name not in seen:
                seen.append(dev_name)

        return {
            "reachable": True,
            "protocol": "indi",
            "host": clean_host,
            "port": port_num,
            "devices": [{"name": name, "type": "INDI Device", "deviceNumber": idx} for idx, name in enumerate(seen)],
            "error": None,
        }
    except Exception as exc:
        logger.debug("INDI probe failed for %s:%s: %s", clean_host, port_num, exc)
        return {
            "reachable": False,
            "protocol": "indi",
            "host": clean_host,
            "port": port_num,
            "devices": [],
            "error": str(exc),
        }
