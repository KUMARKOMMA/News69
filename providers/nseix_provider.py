"""Near-month NIFTY futures from the exchange's public market-watch feed."""
import json
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
from services.http import fetch
from providers.yfinance_provider import finite

URL = 'https://www.nseix.com/api/streamer-market-watch/'


class NSEIXProvider:
    name = 'NSE IX'

    def __init__(self, timeout=8):
        self.timeout = timeout

    def quote(self, instrument):
        payload = json.loads(fetch(URL, timeout=self.timeout))
        now = datetime.now(ZoneInfo('Asia/Kolkata'))
        candidates = []
        for group in payload.get('MBP_data_Market_Watch', []):
            for row in group.get('token_data', []):
                if row.get('SYMBOL') != 'NIFTY' or row.get('INSTRUMENTTYPE') not in ('FUTIDX', 'Index Futures'):
                    continue
                try:
                    expiry = datetime.strptime(row['EXPIRYDATE'], '%d-%b-%Y').date()
                    observed = datetime.strptime(row['LTT'], '%d-%b-%Y %H:%M:%S').replace(tzinfo=ZoneInfo('Asia/Kolkata'))
                except (KeyError, TypeError, ValueError):
                    continue
                price = finite(row.get('LASTPRICE'))
                if expiry < now.date() or price is None or price <= 0 or observed.timestamp() > now.timestamp()+600:
                    continue
                candidates.append((expiry, row, price, observed))
        if not candidates:
            raise ValueError('No usable GIFT Nifty futures quote')
        expiry, row, price, observed = min(candidates, key=lambda x:x[0])
        return {**instrument.metadata(), 'price':price, 'previous_close':finite(row.get('CLOSE')),
                'change':finite(row.get('CHANGE')), 'change_percent':finite(row.get('PERCHANGE')),
                'observed_at':observed.isoformat(), 'fetched_at':datetime.now(timezone.utc).isoformat(),
                'session_low':finite(row.get('LOW')), 'session_high':finite(row.get('HIGH')),
                'market_state':'unknown', 'provider':self.name, 'status':'ok',
                'stale':(now-observed).total_seconds()>900, 'contract_expiry':expiry.isoformat(),
                'source_url':'https://www.nseix.com/',
                'delay_note':'NSE IX public feed · may be delayed · futures expiry '+expiry.isoformat(),
                'change_basis':'previous session close'}
