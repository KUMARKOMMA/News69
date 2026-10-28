"""Yahoo quotes and earnings through yfinance with bounded internal HTTP calls."""

import logging
import math
from datetime import datetime, timezone

import yfinance as yf

from services.http import BoundedSession

log = logging.getLogger(__name__)


def finite(value):
    try:
        value = float(value)
        return value if math.isfinite(value) else None
    except (TypeError, ValueError):
        return None


def epoch(value):
    if isinstance(value, datetime):
        return value.timestamp() if value.tzinfo else None
    return finite(value)


def iso_epoch(value):
    try:
        timestamp = epoch(value)
        return datetime.fromtimestamp(timestamp, timezone.utc).isoformat() if timestamp is not None else None
    except (TypeError, ValueError, OverflowError, OSError):
        return None


class YFinanceProvider:
    name = "yfinance"

    def __init__(self, timeout=8):
        # yfinance shares its data session internally; give all tickers the same
        # bounded session, including cookie, crumb, metadata and earnings calls.
        self.session = BoundedSession(timeout)
        self.timeout = timeout

    def quote(self, instrument):
        try:
            ticker = yf.Ticker(instrument.symbol, session=self.session)
            history = ticker.history(period="1d", interval="5m", auto_adjust=False,
                                     actions=False, timeout=self.timeout, raise_errors=True)
            metadata = ticker.get_history_metadata()
            price = finite(metadata.get("regularMarketPrice"))
            observed = iso_epoch(metadata.get("regularMarketTime"))
            if price is None and not history.empty:
                price = finite(history["Close"].dropna().iloc[-1])
                observed = history.index[-1].to_pydatetime().astimezone(timezone.utc).isoformat()
            if price is None or observed is None:
                raise ValueError("Provider returned no usable price timestamp")
            # A one-day chart's previous close is the previous session baseline.
            previous = finite(metadata.get("previousClose")) or finite(metadata.get("chartPreviousClose"))
            change = price - previous if previous else None
            regular = metadata.get("currentTradingPeriod", {}).get("regular", {})
            start, end = epoch(regular.get("start")), epoch(regular.get("end"))
            now = datetime.now(timezone.utc).timestamp()
            state = "unknown"
            if start and end:
                state = "open" if start <= now < end else "closed"
            if instrument.id == "bitcoin":
                state = "24/7"
            return {
                **instrument.metadata(), "price": price, "previous_close": previous,
                "change": change, "change_percent": change / previous * 100 if previous else None,
                "observed_at": observed, "fetched_at": datetime.now(timezone.utc).isoformat(),
                "session_close": iso_epoch(end), "market_state": state,
                "session_low": finite(history["Low"].min()) if "Low" in history else None,
                "session_high": finite(history["High"].max()) if "High" in history else None,
                "provider": self.name, "status": "ok", "stale": False,
                "delay_note": "Yahoo Finance · may be delayed",
                "change_basis": "previous session close" if instrument.id != "bitcoin" else "previous daily close (UTC)",
            }
        except Exception as error:
            log.warning("Yahoo quote unavailable: %s (%s)", instrument.id, type(error).__name__)
            raise

    def earnings(self, symbol):
        try:
            frame = yf.Ticker(symbol, session=self.session).get_earnings_dates(limit=8)
            if frame is None or frame.empty:
                raise ValueError("No earnings dates returned")
            india = symbol.endswith((".NS", ".BO"))
            zone = "Asia/Kolkata" if india else "America/New_York"
            from zoneinfo import ZoneInfo
            events = []
            for stamp in frame.index:
                value = stamp.to_pydatetime()
                # Do not invent a timezone if the provider has not supplied one.
                if value.tzinfo is None:
                    continue
                value = value.astimezone(ZoneInfo(zone))
                events.append({
                    "id": f"earnings-{symbol}-{value.date()}",
                    "title": f"{symbol.removesuffix('.NS').removesuffix('.BO')} earnings", "kind": "earnings", "region": "India" if india else "US",
                    "date": value.date().isoformat(), "starts_at": None,
                    "timezone": zone, "source": "Yahoo Finance",
                    "source_url": f"https://finance.yahoo.com/quote/{symbol}/calendar/",
                    "status": "estimated", "note": "Provider estimate; confirm with company investor relations.",
                    "verified_at": datetime.now(timezone.utc).isoformat(),
                })
            if not events:
                raise ValueError("No usable earnings dates")
            return events
        except Exception as error:
            log.warning("Earnings unavailable: %s (%s)", symbol, type(error).__name__)
            raise
