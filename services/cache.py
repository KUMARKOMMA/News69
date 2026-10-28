"""Thread-safe bounded TTL storage with a backend-neutral, JSON-only contract."""

import json
import math
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from threading import RLock
from time import monotonic
from typing import Protocol


class CacheBackend(Protocol):
    """A future Redis adapter implements these methods with the same semantics.

    Values must round-trip through JSON. A miss returns None, so a top-level
    None value cannot be stored. Reads never serve expired values by default.
    """

    def get(self, key: str, *, allow_stale: bool = False) -> object | None: ...
    def set(self, key: str, value: object, ttl_seconds: float) -> None: ...
    def delete(self, key: str) -> None: ...
    def clear(self) -> None: ...
    def inspect(self, key: str) -> dict: ...


@dataclass(frozen=True)
class _Entry:
    payload: str
    stored_monotonic: float
    stored_at: str
    ttl_seconds: float


class MemoryTTLCache:
    """Expired entries remain available for explicit stale fallback and health.

    Storage is bounded by entry count. On insert, evict expired entries first,
    then least-recently-used entries. No background cleanup thread is required.
    """

    def __init__(self, max_entries: int = 256, *, clock: Callable[[], float] = monotonic):
        if isinstance(max_entries, bool) or not isinstance(max_entries, int) or max_entries < 1:
            raise ValueError("max_entries must be a positive integer")
        self._max_entries = max_entries
        self._clock = clock
        self._entries: OrderedDict[str, _Entry] = OrderedDict()
        self._lock = RLock()

    def get(self, key: str, *, allow_stale: bool = False) -> object | None:
        with self._lock:
            entry = self._entries.get(key)
            if entry is None:
                return None
            if not allow_stale and self._clock() - entry.stored_monotonic >= entry.ttl_seconds:
                return None
            self._entries.move_to_end(key)
            # Deserialization isolates callers from one another's mutations.
            return json.loads(entry.payload)

    def set(self, key: str, value: object, ttl_seconds: float) -> None:
        if not isinstance(key, str) or not key:
            raise ValueError("Cache key must be a non-empty string")
        if isinstance(ttl_seconds, bool) or not math.isfinite(ttl_seconds) or ttl_seconds <= 0:
            raise ValueError("ttl_seconds must be positive and finite")
        if value is None:
            raise ValueError("None is reserved for cache misses")
        # Reject NaN/Infinity and non-serializable data before touching storage.
        payload = json.dumps(value, allow_nan=False, ensure_ascii=False, separators=(",", ":"))
        with self._lock:
            now = self._clock()
            self._entries[key] = _Entry(payload, now, datetime.now(timezone.utc).isoformat(), ttl_seconds)
            self._entries.move_to_end(key)
            while len(self._entries) > self._max_entries:
                victim = next(
                    (k for k, e in self._entries.items() if now - e.stored_monotonic >= e.ttl_seconds),
                    next(iter(self._entries)),
                )
                del self._entries[victim]

    def delete(self, key: str) -> None:
        with self._lock:
            self._entries.pop(key, None)

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()

    def inspect(self, key: str) -> dict:
        """Return metadata without returning data or extending its lifetime."""
        with self._lock:
            entry = self._entries.get(key)
            if entry is None:
                return {"state": "missing", "age_seconds": None, "updated_at": None,
                        "ttl_seconds": None, "expires_in_seconds": None}
            age = max(0.0, self._clock() - entry.stored_monotonic)
            return {
                "state": "fresh" if age < entry.ttl_seconds else "expired",
                "age_seconds": round(age, 3),
                "updated_at": entry.stored_at,
                "ttl_seconds": entry.ttl_seconds,
                "expires_in_seconds": round(max(0.0, entry.ttl_seconds - age), 3),
            }
