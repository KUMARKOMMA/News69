"""Cache envelopes, refresh coalescing and safe timestamp helpers."""

import logging
from datetime import datetime, timezone
from threading import Lock

log = logging.getLogger(__name__)


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def recent(timestamp, seconds):
    try:
        stamp = datetime.fromisoformat(timestamp)
        age = (datetime.now(timezone.utc) - stamp).total_seconds()
        return 0 <= age <= seconds
    except (TypeError, ValueError):
        return False


class CachedService:
    """One refresh per service per process; failures receive a short retry TTL."""

    def __init__(self, cache, key, ttl):
        self.cache, self.key, self.ttl = cache, key, ttl
        self.lock = Lock()

    def snapshot(self):
        value = self.cache.get(self.key)
        if value is not None:
            return self._envelope(value)
        with self.lock:
            value = self.cache.get(self.key)
            if value is None:
                old = self.cache.get(self.key, allow_stale=True)
                value = self.load(old)
                value["last_attempt_at"] = now_iso()
                retry = min(self.ttl, 30) if value["status"] == "unavailable" else self.ttl
                self.cache.set(self.key, value, retry)
        return self._envelope(value)

    def _envelope(self, value):
        # The cache stores raw data; metadata always reflects the time of this response.
        return {**value, "cache": self.cache.inspect(self.key)}

    def health(self):
        value = self.cache.get(self.key, allow_stale=True)
        if value is None:
            return {"status": "not_initialized"}
        return {key: value.get(key) for key in ("status", "updated_at", "last_attempt_at", "sources")}

    def load(self, old):
        raise NotImplementedError("Subclasses implement provider loading")
