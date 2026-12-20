"""Real network hardware discovery & telescope control (ASCOM Alpaca & INDI).

Uses Python's built-in http.client and socket modules to probe observatory hardware
over LAN / Wi-Fi without external dependencies or shell subprocesses.
"""

from __future__ import annotations

import dataclasses
import http.client
import ipaddress
import json
import logging
import os
import re
import socket
import ssl
import urllib.parse
from typing import Any, Dict, List, Sequence

logger = logging.getLogger("astrolink.network_devices")

_HOST_PATTERN = re.compile(r"^[A-Za-z0-9.\-:\[\]]{1,253}$")
_DEFAULT_PROTOCOL_PORTS: Dict[str, frozenset[int]] = {
    "alpaca": frozenset({11111}),
    "indi": frozenset({7624}),
}
_CLOUD_RUNTIME_ENV_VARS = (
    "K_SERVICE",
    "FLY_APP_NAME",
    "RENDER",
    "RENDER_SERVICE_ID",
    "KOYEB_APP_NAME",
    "RAILWAY_ENVIRONMENT",
)
_CGNAT_NETWORK = ipaddress.ip_network("100.64.0.0/10")
_SAFE_HTTP_ERROR_PATTERN = re.compile(r"^Alpaca server returned HTTP \d{3}\.$")

IPAddress = ipaddress.IPv4Address | ipaddress.IPv6Address
IPNetwork = ipaddress.IPv4Network | ipaddress.IPv6Network


@dataclasses.dataclass(frozen=True)
class ValidatedTarget:
    """Represents a DNS-resolved, policy-validated network hardware target."""

    host: str
    lookup_host: str
    resolved_ip: str
    port: int


def _parse_bool_env(name: str) -> bool | None:
    raw = os.environ.get(name)
    if raw is None:
        return None
    normalized = raw.strip().lower()
    if not normalized:
        return None
    if normalized in {"1", "true", "yes", "on"}:
        return True
    if normalized in {"0", "false", "no", "off"}:
        return False
    return None


def is_cloud_mode() -> bool:
    """Returns True when running in a cloud deployment where private/loopback targets should be blocked."""
    explicit_cloud = _parse_bool_env("ASTROLINK_CLOUD_MODE")
    if explicit_cloud is not None:
        return explicit_cloud
    if _parse_bool_env("ASTROLINK_ENABLE_NETWORK_HARDWARE") is False:
        return True
    return any(bool(os.environ.get(var, "").strip()) for var in _CLOUD_RUNTIME_ENV_VARS)


def is_network_hardware_enabled() -> bool:
    """Returns True when local network hardware control routes are enabled."""
    explicit = _parse_bool_env("ASTROLINK_ENABLE_NETWORK_HARDWARE")
    if explicit is not None:
        return explicit
    return not is_cloud_mode()


def _get_allowed_cidrs() -> List[IPNetwork]:
    raw = os.environ.get("ASTROLINK_ALLOWED_HARDWARE_CIDRS", "").strip()
    if not raw:
        return []
    networks: List[IPNetwork] = []
    for token in raw.split(","):
        entry = token.strip()
        if not entry:
            continue
        try:
            networks.append(ipaddress.ip_network(entry, strict=False))
        except ValueError:
            raise ValueError("Invalid ASTROLINK_ALLOWED_HARDWARE_CIDRS configuration.") from None
    return networks


def _get_allowed_ports(protocol: str) -> frozenset[int]:
    raw = os.environ.get("ASTROLINK_ALLOWED_HARDWARE_PORTS", "").strip()
    if raw:
        ports: List[int] = []
        for token in raw.split(","):
            entry = token.strip()
            if not entry:
                continue
            try:
                port_num = int(entry)
            except ValueError:
                raise ValueError("Invalid ASTROLINK_ALLOWED_HARDWARE_PORTS configuration.") from None
            if not (1 <= port_num <= 65535):
                raise ValueError("Invalid ASTROLINK_ALLOWED_HARDWARE_PORTS configuration.")
            ports.append(port_num)
        if ports:
            return frozenset(ports)
    return _DEFAULT_PROTOCOL_PORTS.get(protocol.lower(), frozenset({11111}))


def _validate_host(host: str) -> str:
    """Validates and normalizes a hostname or IP literal without scheme/path injection."""
    clean = str(host or "").strip()
    if not clean or any(c in clean for c in ("/", "\\", "@", "?", "#", " ", "\n", "\r")):
        raise ValueError("Invalid host format. Provide hostname or IP address only.")
    if not _HOST_PATTERN.match(clean):
        raise ValueError("Host contains unsupported characters.")
    if ("[" in clean or "]" in clean) and not (clean.startswith("[") and clean.endswith("]") and clean.count("[") == 1 and clean.count("]") == 1):
        raise ValueError("Invalid bracketed IPv6 host format.")
    return clean


def _normalize_ip(raw_ip: str) -> IPAddress:
    """Parses an IP address and unwraps IPv4-mapped IPv6 addresses before policy evaluation."""
    ip_obj = ipaddress.ip_address(raw_ip)
    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
        return ip_obj.ipv4_mapped
    return ip_obj


def _validate_resolved_ip(
    ip_obj: IPAddress,
    *,
    allowed_cidrs: Sequence[IPNetwork],
    cloud_mode: bool,
) -> None:
    """Enforces outbound IP policy against SSRF targets (link-local, metadata, unspecified, etc.)."""
    if ip_obj.is_unspecified:
        raise ValueError("Target IP address is unspecified and not allowed.")
    if ip_obj.is_link_local:
        raise ValueError("Target IP address is link-local and not allowed.")
    if ip_obj.is_multicast:
        raise ValueError("Target IP address is multicast and not allowed.")
    if ip_obj.is_reserved and not ip_obj.is_loopback:
        raise ValueError("Target IP address is reserved and not allowed.")

    if allowed_cidrs:
        if any(ip_obj in net for net in allowed_cidrs):
            return
        raise ValueError("Target IP address is not in the allowed hardware network range.")

    if isinstance(ip_obj, ipaddress.IPv4Address) and ip_obj in _CGNAT_NETWORK:
        raise ValueError("Target IP address is in a disallowed address range.")

    if cloud_mode:
        if ip_obj.is_loopback or ip_obj.is_private or not ip_obj.is_global:
            raise ValueError("Target IP address is blocked in cloud mode.")
        return

    if not (ip_obj.is_loopback or ip_obj.is_private or ip_obj.is_global):
        raise ValueError("Target IP address is in a disallowed address range.")


def validate_network_target(host: str, port: int, *, protocol: str = "alpaca") -> ValidatedTarget:
    """Validates host/port, resolves DNS once, enforces IP policy, and returns a pinned target."""
    clean_host = _validate_host(host)
    lookup_host = clean_host[1:-1] if clean_host.startswith("[") and clean_host.endswith("]") else clean_host

    try:
        port_num = int(port)
    except (TypeError, ValueError):
        raise ValueError("Port must be an integer between 1 and 65535.") from None
    if not (1 <= port_num <= 65535):
        raise ValueError("Port must be between 1 and 65535.")

    allowed_ports = _get_allowed_ports(protocol)
    if port_num not in allowed_ports:
        raise ValueError("Target port is not allowed by hardware network policy.")

    try:
        addr_infos = socket.getaddrinfo(lookup_host, port_num, type=socket.SOCK_STREAM)
    except OSError:
        raise ValueError("Target host could not be resolved.") from None

    if not addr_infos:
        raise ValueError("Target host could not be resolved.")

    allowed_cidrs = _get_allowed_cidrs()
    cloud_mode = is_cloud_mode()
    validated_ips: List[str] = []
    seen_ips: set[str] = set()

    for _family, _socktype, _proto, _canonname, sockaddr in addr_infos:
        raw_ip = str(sockaddr[0])
        if raw_ip in seen_ips:
            continue
        seen_ips.add(raw_ip)
        try:
            normalized = _normalize_ip(raw_ip)
        except ValueError:
            raise ValueError("Target host resolved to an invalid IP address.") from None
        _validate_resolved_ip(normalized, allowed_cidrs=allowed_cidrs, cloud_mode=cloud_mode)
        validated_ips.append(str(normalized))

    if not validated_ips:
        raise ValueError("Target host could not be resolved.")

    return ValidatedTarget(
        host=clean_host,
        lookup_host=lookup_host,
        resolved_ip=validated_ips[0],
        port=port_num,
    )


def _format_host_header(lookup_host: str, port: int, use_tls: bool) -> str:
    host_part = f"[{lookup_host}]" if ":" in lookup_host else lookup_host
    default_port = 443 if use_tls else 80
    if port == default_port:
        return host_part
    return f"{host_part}:{port}"


class _PinnedHTTPSConnection(http.client.HTTPSConnection):
    """HTTPSConnection pinned to a validated IP while preserving TLS SNI / certificate hostname."""

    def __init__(
        self,
        resolved_ip: str,
        port: int,
        server_hostname: str,
        timeout: float,
        context: ssl.SSLContext | None = None,
    ) -> None:
        super().__init__(resolved_ip, port, timeout=timeout, context=context)
        self._pinned_server_hostname = server_hostname

    def connect(self) -> None:
        sock = socket.create_connection((self.host, self.port), self.timeout, self.source_address)
        self.sock = self._context.wrap_socket(sock, server_hostname=self._pinned_server_hostname)


def _sanitize_probe_error(exc: Exception, protocol: str) -> str:
    if isinstance(exc, (TimeoutError, socket.timeout)):
        return f"{protocol} server timed out."
    if isinstance(exc, ConnectionRefusedError):
        return f"{protocol} server refused connection."
    if isinstance(exc, json.JSONDecodeError):
        return f"{protocol} server returned an invalid JSON response."
    if isinstance(exc, RuntimeError):
        msg = str(exc)
        if _SAFE_HTTP_ERROR_PATTERN.match(msg):
            return msg
        return f"{protocol} request failed."
    if isinstance(exc, OSError):
        return f"Unable to connect to {protocol} server."
    return f"{protocol} probe failed."


def _alpaca_request(
    host: str,
    port: int,
    method: str,
    path: str,
    use_tls: bool = False,
    timeout: float = 2.5,
    form_body: Dict[str, Any] | None = None,
    _validated_target: ValidatedTarget | None = None,
) -> Dict[str, Any]:
    """Executes an HTTP/HTTPS request against an ASCOM Alpaca endpoint cleanly."""
    target = _validated_target or validate_network_target(host, port, protocol="alpaca")

    if use_tls:
        conn: http.client.HTTPConnection = _PinnedHTTPSConnection(
            target.resolved_ip,
            target.port,
            server_hostname=target.lookup_host,
            timeout=float(timeout),
        )
    else:
        conn = http.client.HTTPConnection(target.resolved_ip, target.port, timeout=float(timeout))

    try:
        headers: Dict[str, str] = {
            "Accept": "application/json",
            "Host": _format_host_header(target.lookup_host, target.port, use_tls),
        }
        body_str: str | None = None
        if form_body is not None:
            headers["Content-Type"] = "application/x-www-form-urlencoded"
            body_str = urllib.parse.urlencode(form_body)
        conn.request(method, path, body=body_str, headers=headers)
        resp = conn.getresponse()
        raw = resp.read(262144).decode("utf-8", errors="replace")
        if resp.status >= 400:
            raise RuntimeError(f"Alpaca server returned HTTP {resp.status}.")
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
    target = validate_network_target(host, port, protocol="alpaca")
    try:
        ver_payload = _alpaca_request(
            target.host,
            target.port,
            "GET",
            "/management/apiversions",
            use_tls=use_tls,
            timeout=timeout,
            _validated_target=target,
        )
        dev_payload = _alpaca_request(
            target.host,
            target.port,
            "GET",
            "/management/v1/configureddevices",
            use_tls=use_tls,
            timeout=timeout,
            _validated_target=target,
        )
        raw_devices = dev_payload.get("Value") or []
        devices: List[Dict[str, Any]] = []
        if isinstance(raw_devices, list):
            for dev in raw_devices:
                if isinstance(dev, dict):
                    devices.append({
                        "name": str(dev.get("DeviceName", "Alpaca Device")),
                        "type": str(dev.get("DeviceType", "Unknown")),
                        "deviceNumber": int(dev.get("DeviceNumber", 0)),
                        "uniqueId": str(dev.get("UniqueID", "")),
                    })
        return {
            "reachable": True,
            "protocol": "alpaca",
            "host": target.host,
            "port": target.port,
            "useTls": bool(use_tls),
            "apiVersions": ver_payload.get("Value") or [1],
            "devices": devices,
            "error": None,
        }
    except ValueError:
        raise
    except Exception as exc:
        logger.debug("Alpaca probe failed for %s:%s: %s", target.host, target.port, exc)
        return {
            "reachable": False,
            "protocol": "alpaca",
            "host": target.host,
            "port": target.port,
            "useTls": bool(use_tls),
            "apiVersions": [],
            "devices": [],
            "error": _sanitize_probe_error(exc, protocol="Alpaca"),
        }


def get_alpaca_mount_status(
    host: str,
    port: int = 11111,
    device_num: int = 0,
    use_tls: bool = False,
    timeout: float = 2.5,
) -> Dict[str, Any]:
    """Reads live Equatorial/AltAz coordinates and tracking state from an Alpaca telescope."""
    target = validate_network_target(host, port, protocol="alpaca")
    dev_idx = int(device_num)

    def _get_val(prop: str, default: Any = None) -> Any:
        try:
            res = _alpaca_request(
                target.host,
                target.port,
                "GET",
                f"/api/v1/telescope/{dev_idx}/{prop}?ClientID=1&ClientTransactionID=1",
                use_tls=use_tls,
                timeout=timeout,
                _validated_target=target,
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
        "host": target.host,
        "port": target.port,
        "useTls": bool(use_tls),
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
    target = validate_network_target(host, port, protocol="alpaca")
    dev_idx = int(device_num)
    if not (0.0 <= float(ra_hours) <= 24.0):
        raise ValueError("Right Ascension must be between 0.0 and 24.0 hours.")
    if not (-90.0 <= float(dec_deg) <= 90.0):
        raise ValueError("Declination must be between -90.0 and +90.0 degrees.")

    res = _alpaca_request(
        target.host,
        target.port,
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
        _validated_target=target,
    )
    err_num = int(res.get("ErrorNumber", 0) or 0)
    if err_num != 0:
        raise RuntimeError(f"Alpaca slew error {err_num}.")

    return {
        "status": "slewing",
        "raHours": round(float(ra_hours), 4),
        "decDeg": round(float(dec_deg), 4),
    }


def probe_indi_server(host: str, port: int = 7624, timeout: float = 2.0) -> Dict[str, Any]:
    """Queries an INDI server (Raspberry Pi / Astroberry / Stellarmate) for registered devices."""
    target = validate_network_target(host, port, protocol="indi")

    try:
        chunks: List[str] = []
        with socket.create_connection((target.resolved_ip, target.port), timeout=float(timeout)) as sock:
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
            "host": target.host,
            "port": target.port,
            "devices": [{"name": name, "type": "INDI Device", "deviceNumber": idx} for idx, name in enumerate(seen)],
            "error": None,
        }
    except ValueError:
        raise
    except Exception as exc:
        logger.debug("INDI probe failed for %s:%s: %s", target.host, target.port, exc)
        return {
            "reachable": False,
            "protocol": "indi",
            "host": target.host,
            "port": target.port,
            "devices": [],
            "error": _sanitize_probe_error(exc, protocol="INDI"),
        }
