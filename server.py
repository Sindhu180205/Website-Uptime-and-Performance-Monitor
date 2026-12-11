"""CloudPulse zero-dependency Python 3 backend server and endpoint probe service."""

from __future__ import annotations

import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent
LOG_PATTERN = re.compile(
    r'^(\S+) \S+ \S+ \[([^\]]+)\] "(\S+) (\S+)[^"]*" (\d{3}) (\d+|-)'
)


def parse_access_log_line(line: str) -> dict[str, Any] | None:
    """Parse a single Apache/Nginx Common or Combined access log line."""
    match = LOG_PATTERN.match(line.strip())
    if not match:
        return None
    ip, timestamp, method, path, status_str, bytes_str = match.groups()
    try:
        last_octet = abs(int(ip.split(".")[-1]))
    except ValueError:
        last_octet = 0
    return {
        "ip": ip,
        "srv": last_octet % 3,
        "timestamp": timestamp,
        "method": method,
        "path": path,
        "status": int(status_str),
        "bytes": 0 if bytes_str == "-" else int(bytes_str),
    }


def probe_url(url: str, base_port: int = 8080, timeout: float = 6.0) -> dict[str, Any]:
    """Perform a live HTTP/HTTPS health check and measure response latency in ms."""
    target = url.strip()
    if target.startswith("/"):
        target = f"http://127.0.0.1:{base_port}{target}"

    parsed = urllib.parse.urlparse(target)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return {
            "ok": False,
            "status": 0,
            "latency_ms": 0.0,
            "error": "Only http:// and https:// URLs are supported",
        }

    req = urllib.request.Request(
        target,
        method="GET",
        headers={"User-Agent": "CloudPulseMonitor/1.0"},
    )
    started = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            elapsed = (time.perf_counter() - started) * 1000.0
            code = int(resp.status)
            return {
                "ok": code < 500,
                "status": code,
                "latency_ms": round(elapsed, 2),
                "error": None,
            }
    except urllib.error.HTTPError as exc:
        elapsed = (time.perf_counter() - started) * 1000.0
        return {
            "ok": exc.code < 500,
            "status": int(exc.code),
            "latency_ms": round(elapsed, 2),
            "error": str(exc.reason),
        }
    except Exception as exc:  # noqa: BLE001
        elapsed = (time.perf_counter() - started) * 1000.0
        return {
            "ok": False,
            "status": 0,
            "latency_ms": round(elapsed, 2),
            "error": str(exc),
        }


class CloudPulseHandler(SimpleHTTPRequestHandler):
    """HTTP handler serving static CloudPulse assets and JSON monitoring APIs."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, directory=str(ROOT_DIR), **kwargs)

    def _send_json(self, status_code: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/health":
            self._send_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "service": "cloudpulse",
                    "timestamp": time.time(),
                },
            )
            return
        super().do_GET()

    def do_POST(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path != "/api/check":
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Endpoint not found"})
            return

        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > 16384:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid request body"})
            return

        try:
            data = json.loads(self.rfile.read(length).decode("utf-8"))
        except json.JSONDecodeError:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Malformed JSON"})
            return

        url = str(data.get("url", "")).strip()
        if not url:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Missing url field"})
            return

        port = self.server.server_address[1]
        result = probe_url(url, base_port=port)
        self._send_json(HTTPStatus.OK, result)

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        # Keep console output clean unless debugging
        if os.environ.get("CLOUDPULSE_VERBOSE") == "1":
            super().log_message(format, *args)


def create_server(host: str = "127.0.0.1", port: int = 8080) -> ThreadingHTTPServer:
    """Create a configured ThreadingHTTPServer instance."""
    return ThreadingHTTPServer((host, port), CloudPulseHandler)


def create_server_with_fallback(
    host: str = "127.0.0.1",
    preferred_port: int | None = None,
    fallback_ports: tuple[int, ...] = (8080, 8000, 5050, 3000, 8888, 0),
) -> ThreadingHTTPServer:
    """Bind to preferred_port, or try fallback ports if Windows/OS denies or occupies it."""
    if preferred_port is not None:
        return create_server(host=host, port=preferred_port)

    last_err: OSError | None = None
    for candidate in fallback_ports:
        try:
            return create_server(host=host, port=candidate)
        except OSError as exc:
            last_err = exc
    assert last_err is not None
    raise last_err


def main() -> None:
    env_port = os.environ.get("PORT")
    preferred_port = int(env_port) if env_port else None
    host = os.environ.get("HOST", "127.0.0.1")
    server = create_server_with_fallback(host=host, preferred_port=preferred_port)
    actual_port = server.server_address[1]
    print(f"CloudPulse server listening on http://{host}:{actual_port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down CloudPulse server.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
