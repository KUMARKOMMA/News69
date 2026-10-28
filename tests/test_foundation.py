"""Offline behavior tests for configuration, HTTP responses, and TTL storage."""

import os
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from app import create_app
from config import load_config
from services.cache import MemoryTTLCache


class CacheTests(unittest.TestCase):
    def setUp(self):
        self.now = 100.0
        self.cache = MemoryTTLCache(2, clock=lambda: self.now)

    def test_expiry_boundary_and_explicit_stale(self):
        self.cache.set("quotes", {"price": 100}, 60)
        self.now += 59.999
        self.assertEqual(self.cache.get("quotes"), {"price": 100})
        self.now += 0.001
        self.assertIsNone(self.cache.get("quotes"))
        self.assertEqual(self.cache.get("quotes", allow_stale=True), {"price": 100})
        self.assertEqual(self.cache.inspect("quotes")["state"], "expired")

    def test_age_and_timestamp(self):
        self.cache.set("news", [], 300)
        self.now += 12
        info = self.cache.inspect("news")
        self.assertEqual(info["age_seconds"], 12)
        self.assertEqual(info["expires_in_seconds"], 288)
        self.assertTrue(info["updated_at"].endswith("+00:00"))

    def test_input_and_output_mutation_are_isolated(self):
        value = {"items": [1]}
        self.cache.set("x", value, 10)
        value["items"].append(2)
        result = self.cache.get("x")
        result["items"].append(3)
        self.assertEqual(self.cache.get("x"), {"items": [1]})

    def test_lru_eviction(self):
        self.cache.set("a", 1, 10)
        self.cache.set("b", 2, 10)
        self.cache.get("a")
        self.cache.set("c", 3, 10)
        self.assertIsNone(self.cache.get("b"))
        self.assertEqual(self.cache.get("a"), 1)

    def test_expired_evicted_before_fresh(self):
        self.cache.set("a", 1, 100)
        self.cache.set("b", 2, 1)
        self.now += 2
        self.cache.set("c", 3, 10)
        self.assertEqual(self.cache.get("a"), 1)
        self.assertIsNone(self.cache.get("b", allow_stale=True))

    def test_replace_resets_expiry(self):
        self.cache.set("x", 1, 10)
        self.now += 9
        self.cache.set("x", 2, 10)
        self.now += 2
        self.assertEqual(self.cache.get("x"), 2)
        self.assertEqual(self.cache.inspect("x")["age_seconds"], 2)

    def test_invalid_values_and_ttls(self):
        for ttl in (0, -1, float("nan"), float("inf"), True):
            with self.subTest(ttl=ttl), self.assertRaises(ValueError):
                self.cache.set("x", 1, ttl)
        for value in (None, float("nan"), object()):
            with self.subTest(value=value), self.assertRaises((TypeError, ValueError)):
                self.cache.set("x", value, 10)

    def test_delete_clear_and_falsy_values(self):
        self.cache.set("zero", 0, 10)
        self.assertEqual(self.cache.get("zero"), 0)
        self.cache.delete("zero")
        self.cache.delete("absent")
        self.cache.set("empty", [], 10)
        self.cache.clear()
        self.assertEqual(self.cache.inspect("empty")["state"], "missing")

    def test_concurrent_read_write(self):
        cache = MemoryTTLCache(100)
        def task(i):
            cache.set(str(i), {"i": i}, 60)
            return cache.get(str(i))
        with ThreadPoolExecutor(max_workers=8) as pool:
            self.assertEqual(list(pool.map(task, range(100))), [{"i": i} for i in range(100)])


class ConfigTests(unittest.TestCase):
    @patch.dict(os.environ, {}, clear=True)
    def test_defaults(self):
        config = load_config(read_dotenv=False)
        self.assertEqual(config["QUOTES_CACHE_TTL"], 60)
        self.assertEqual(config["NEWS_CACHE_TTL"], 300)
        self.assertEqual(config["EXTERNAL_TIMEOUT_SECONDS"], 8)
        self.assertEqual(config["INDIA_TIMEZONE"], "Asia/Kolkata")

    @patch.dict(os.environ, {}, clear=True)
    def test_dotenv_and_environment_precedence(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / ".env"
            path.write_text("PORT=6000\nNEWS_CACHE_TTL=120\n", encoding="utf-8")
            os.environ["PORT"] = "7000"
            config = load_config(env_path=path)
            self.assertEqual(config["PORT"], 7000)
            self.assertEqual(config["NEWS_CACHE_TTL"], 120)

    def test_reject_bad_configuration(self):
        cases = {"PORT": "invalid", "NEWS_CACHE_TTL": "0", "LOG_LEVEL": "LOUD",
                 "EXTERNAL_TIMEOUT_SECONDS": "9", "CACHE_BACKEND": "redis",
                 "QUOTE_PROVIDER": "fyers", "HOST": " "}
        for key, value in cases.items():
            with self.subTest(key=key), patch.dict(os.environ, {key: value}, clear=True):
                with self.assertRaises(ValueError):
                    load_config(read_dotenv=False)


class AppTests(unittest.TestCase):
    def setUp(self):
        with patch.dict(os.environ, {}, clear=True):
            self.app = create_app({"TESTING": True})
        self.client = self.app.test_client()

    def test_root_and_health(self):
        self.assertIn(b"K69 News Report", self.client.get("/").data)
        response = self.client.get("/api/health")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["providers"]["quotes"]["status"], "not_initialized")
        self.assertEqual(response.json["cache"]["news"]["state"], "missing")
        self.assertEqual(response.headers["Cache-Control"], "no-store")

    def test_health_reports_actual_cache(self):
        self.app.extensions["market_cache"].set("quotes", {"status": "ok", "quotes": []}, 60)
        self.assertEqual(self.client.get("/api/health").json["cache"]["quotes"]["state"], "fresh")

    def test_errors_are_json_and_keep_allow_header(self):
        response = self.client.get("/api/does-not-exist")
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json["error"]["code"], 404)
        response = self.client.post("/api/health")
        self.assertEqual(response.status_code, 405)
        self.assertIn("GET", response.headers["Allow"])

    def test_unexpected_error_is_logged_and_sanitized(self):
        def fail():
            raise RuntimeError("private-provider-detail")
        self.app.add_url_rule("/failure", "failure", fail)
        with self.assertLogs(self.app.logger, level="ERROR"):
            response = self.client.get("/failure")
        self.assertEqual(response.status_code, 500)
        self.assertNotIn("private-provider-detail", response.get_data(as_text=True))

    def test_application_cache_isolation(self):
        with patch.dict(os.environ, {}, clear=True):
            other = create_app({"TESTING": True})
        self.app.extensions["market_cache"].set("quotes", [1], 60)
        self.assertIsNone(other.extensions["market_cache"].get("quotes"))


if __name__ == "__main__":
    unittest.main()
