"""Concurrent quotes with per-instrument failure isolation and stale fallback."""

from concurrent.futures import ThreadPoolExecutor

from providers.base import BANK_NIFTY, INSTRUMENTS
from services.common import CachedService, now_iso, recent
from providers.nseix_provider import NSEIXProvider


class QuotesService(CachedService):
    def __init__(self, cache, provider, ttl=60, fyers=None):
        super().__init__(cache, "quotes", ttl)
        self.provider, self.fyers = provider, fyers
        timeout = getattr(provider, 'timeout', 8)
        self.nseix = NSEIXProvider(timeout if isinstance(timeout, (int,float)) else 8)
        self.instruments = INSTRUMENTS + ([BANK_NIFTY] if fyers else [])

    def load(self, old):
        previous = {q["id"]: q for q in (old or {}).get("quotes", [])}

        def one(instrument):
            provider = self.fyers if self.fyers and instrument.region == "India" else self.provider
            if instrument.id == 'giftnifty':
                provider = self.nseix
            try:
                return provider.quote(instrument)
            except Exception:
                prior = previous.get(instrument.id)
                if prior and prior.get("price") is not None and recent(prior.get("fetched_at"), 6 * 3600):
                    return {**prior, "stale": True, "status": "stale",
                            "error": "Provider unavailable; showing last successful quote"}
                return {**instrument.metadata(), "price": None, "change": None,
                        "change_percent": None, "observed_at": None, "fetched_at": None,
                        "provider": provider.name, "status": "unavailable", "stale": False,
                        "error": "Quote unavailable"}

        with ThreadPoolExecutor(max_workers=6) as pool:
            quotes = list(pool.map(one, self.instruments))
        good = sum(q["status"] == "ok" for q in quotes)
        any_data = any(q["price"] is not None for q in quotes)
        return {
            "quotes": quotes, "updated_at": now_iso() if good else (old or {}).get("updated_at"),
            "status": "ok" if good == len(quotes) else "degraded" if any_data else "unavailable",
            "sources": [{"name": name, "status": "ok" if all(q["status"] == "ok" for q in quotes if q["provider"] == name)
                         else "degraded"} for name in sorted({q["provider"] for q in quotes})],
        }

