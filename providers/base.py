"""Provider contract and market metadata, kept independent of Flask."""

from dataclasses import asdict, dataclass
from typing import Protocol


@dataclass(frozen=True)
class Instrument:
    id: str
    name: str
    symbol: str
    region: str
    timezone: str
    currency: str
    kind: str = "index"
    unit: str = "points"

    def metadata(self):
        return asdict(self)


INSTRUMENTS = [
    Instrument("sp500", "S&P 500", "^GSPC", "US", "America/New_York", "USD"),
    Instrument("nasdaq", "Nasdaq", "^IXIC", "US", "America/New_York", "USD"),
    Instrument("dow", "Dow Jones", "^DJI", "US", "America/New_York", "USD"),
    Instrument("sox", "PHLX Semiconductor", "^SOX", "US", "America/New_York", "USD"),
    Instrument("nikkei", "Nikkei 225", "^N225", "Asia", "Asia/Tokyo", "JPY"),
    Instrument("hangseng", "Hang Seng", "^HSI", "Asia", "Asia/Hong_Kong", "HKD"),
    Instrument("ftse", "FTSE 100", "^FTSE", "Europe", "Europe/London", "GBP"),
    Instrument("dax", "DAX", "^GDAXI", "Europe", "Europe/Berlin", "EUR"),
    Instrument("sensex", "Sensex", "^BSESN", "India", "Asia/Kolkata", "INR"),
    Instrument("nifty", "Nifty 50", "^NSEI", "India", "Asia/Kolkata", "INR"),
    Instrument("giftnifty", "GIFT Nifty futures", "NIFTY", "India", "Asia/Kolkata", "USD"),
    Instrument("usdinr", "USD/INR", "INR=X", "India", "Asia/Kolkata", "INR", "asset", "INR/USD"),
    Instrument("wti", "WTI Crude", "CL=F", "Macro", "America/New_York", "USD", "asset", "USD/bbl"),
    Instrument("brent", "Brent Crude", "BZ=F", "Macro", "America/New_York", "USD", "asset", "USD/bbl"),
    Instrument("gold", "Gold", "GC=F", "Macro", "America/New_York", "USD", "asset", "USD/oz"),
    Instrument("silver", "Silver futures", "SI=F", "Macro", "America/New_York", "USD", "asset", "USD/troy oz"),
    Instrument("naturalgas", "Natural gas futures", "NG=F", "Macro", "America/New_York", "USD", "asset", "USD/MMBtu"),
    Instrument("bitcoin", "Bitcoin", "BTC-USD", "Macro", "UTC", "USD", "asset", "USD"),
    Instrument("dollar", "Dollar Index", "DX-Y.NYB", "Macro", "America/New_York", "USD", "asset", "points"),
]
BANK_NIFTY = Instrument("banknifty", "Bank Nifty", "^NSEBANK", "India", "Asia/Kolkata", "INR")


class QuoteProvider(Protocol):
    name: str

    def quote(self, instrument: Instrument) -> dict:
        """Return price, change, timestamps and provider metadata; raise on failure."""
        ...

