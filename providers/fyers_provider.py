"""Optional read-only FYERS adapter for Indian indices; Yahoo handles the rest."""

import json
import logging
from datetime import datetime, timezone

from providers.yfinance_provider import finite, iso_epoch
from services.http import fetch

log = logging.getLogger(__name__)
SYMBOLS = {"nifty": "NSE:NIFTY50-INDEX", "banknifty": "NSE:NIFTYBANK-INDEX",
           "sensex": "BSE:SENSEX-INDEX"}


class FyersProvider:
    name = "fyers"

    def __init__(self, client_id, access_token, timeout=8):
        self.authorization = f"{client_id}:{access_token}"
        self.timeout = timeout

    def quote(self, instrument):
        try:
            symbol = SYMBOLS[instrument.id]
            payload = json.loads(fetch(
                "https://api-t1.fyers.in/data/quotes", timeout=self.timeout,
                params={"symbols": symbol}, headers={"Authorization": self.authorization},
            ))
            if payload.get("s") != "ok":
                raise ValueError("FYERS authorization or quote failure")
            item = next(x for x in payload.get("d", []) if x.get("n") == symbol and x.get("s") == "ok")
            value = item["v"]
            price, previous = finite(value.get("lp")), finite(value.get("prev_close_price"))
            if price is None:
                raise ValueError("FYERS quote missing")
            change = price - previous if previous else None
            return {
                **instrument.metadata(), "price": price, "previous_close": previous,
                "change": change, "change_percent": change / previous * 100 if previous else None,
                "observed_at": iso_epoch(value.get("tt")),
                "fetched_at": datetime.now(timezone.utc).isoformat(), "session_close": None,
                "market_state": "unknown", "provider": self.name, "status": "ok", "stale": False,
                "delay_note": "FYERS · exchange timestamp when supplied",
                "change_basis": "previous session close",
            }
        except Exception as error:
            log.warning("FYERS quote unavailable: %s (%s)", instrument.id, type(error).__name__)
            raise
