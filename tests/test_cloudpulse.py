"""Automated tests for CloudPulse server, static assets, samples, and endpoint probes."""

from __future__ import annotations

import json
import sys
import threading
import unittest
import urllib.request
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT))

import server  # noqa: E402


class CloudPulseTests(unittest.TestCase):
    """Verify static assets, sample logs, log parsing, and live HTTP server APIs."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.httpd = server.create_server(host="127.0.0.1", port=0)
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def test_required_files_exist(self) -> None:
        for rel in (
            "index.html",
            "styles.css",
            "app.js",
            "server.py",
            "samples/ecommerce-access.log",
            "samples/incident-spike.log",
        ):
            self.assertTrue((PROJECT_ROOT / rel).is_file(), f"Missing {rel}")

    def test_sample_logs_parse_cleanly(self) -> None:
        for sample_name in ("ecommerce-access.log", "incident-spike.log"):
            lines = (PROJECT_ROOT / "samples" / sample_name).read_text(encoding="utf-8").splitlines()
            parsed = [server.parse_access_log_line(line) for line in lines if line.strip()]
            self.assertEqual(len(parsed), len(lines))
            self.assertTrue(all(item is not None for item in parsed))

    def test_parse_access_log_line_edge_cases(self) -> None:
        line = '10.0.1.16 - - [11/Dec/2026:09:10:05 +0530] "POST /api/v1/orders HTTP/1.1" 503 -'
        parsed = server.parse_access_log_line(line)
        self.assertIsNotNone(parsed)
        assert parsed is not None
        self.assertEqual(parsed["srv"], 16 % 3)
        self.assertEqual(parsed["status"], 503)
        self.assertEqual(parsed["bytes"], 0)
        self.assertEqual(parsed["path"], "/api/v1/orders")
        self.assertIsNone(server.parse_access_log_line("not a valid log line"))

    def test_all_js_dom_ids_exist_in_html(self) -> None:
        import re

        html = (PROJECT_ROOT / "index.html").read_text(encoding="utf-8")
        js = (PROJECT_ROOT / "app.js").read_text(encoding="utf-8")
        html_ids = set(re.findall(r'id="([^"]+)"', html))
        js_ids = set(re.findall(r"\$\('([^']+)'\)", js))
        self.assertTrue(len(js_ids) > 10)
        self.assertEqual(sorted(js_ids - html_ids), [])

    def test_samples_served_over_http(self) -> None:
        for rel in ("styles.css", "app.js", "samples/ecommerce-access.log", "samples/incident-spike.log"):
            with urllib.request.urlopen(f"http://127.0.0.1:{self.port}/{rel}", timeout=5) as resp:
                self.assertEqual(resp.status, 200)
                self.assertGreater(len(resp.read()), 0)

    def test_static_index_and_health_endpoint(self) -> None:
        with urllib.request.urlopen(f"http://127.0.0.1:{self.port}/index.html", timeout=5) as resp:
            self.assertEqual(resp.status, 200)
            html = resp.read().decode("utf-8")
            self.assertIn("CloudPulse", html)
            self.assertIn("webkitdirectory", html)

        with urllib.request.urlopen(f"http://127.0.0.1:{self.port}/api/health", timeout=5) as resp:
            self.assertEqual(resp.status, 200)
            payload = json.loads(resp.read().decode("utf-8"))
            self.assertTrue(payload["ok"])
            self.assertEqual(payload["service"], "cloudpulse")

    def test_api_check_local_and_invalid_scheme(self) -> None:
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}/api/check",
            data=json.dumps({"url": "/api/health"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            self.assertEqual(resp.status, 200)
            data = json.loads(resp.read().decode("utf-8"))
            self.assertTrue(data["ok"])
            self.assertEqual(data["status"], 200)
            self.assertGreaterEqual(data["latency_ms"], 0.0)

        bad_req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}/api/check",
            data=json.dumps({"url": "file:///etc/passwd"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(bad_req, timeout=5) as resp:
            self.assertEqual(resp.status, 200)
            data = json.loads(resp.read().decode("utf-8"))
            self.assertFalse(data["ok"])
            self.assertEqual(data["status"], 0)
            self.assertIn("Only http://", data["error"])

    def test_create_server_with_fallback_skips_blocked_port(self) -> None:
        from unittest import mock

        real_create = server.create_server

        def fake_create(host: str = "127.0.0.1", port: int = 8080):
            if port == 8080:
                raise PermissionError(10013, "Permission denied")
            return real_create(host=host, port=port)

        with mock.patch("server.create_server", side_effect=fake_create):
            srv = server.create_server_with_fallback(
                host="127.0.0.1",
                preferred_port=None,
                fallback_ports=(8080, 0),
            )
            try:
                self.assertNotEqual(srv.server_address[1], 8080)
                self.assertGreater(srv.server_address[1], 0)
            finally:
                srv.server_close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
