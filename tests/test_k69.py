"""Regression coverage for K69 branding, market tabs, FX and India events."""
import os
import unittest
from unittest.mock import patch
from app import create_app
from providers.base import INSTRUMENTS
from services.events import parse_india_earnings, upcoming
from datetime import date

class K69Tests(unittest.TestCase):
    def test_india_results_only(self):
        rows=[{'bm_symbol':'RELIANCE','bm_date':'30-Oct-2026','bm_purpose':'Financial Results/Other business matters'},
              {'bm_symbol':'OTHER','bm_date':'30-Oct-2026','bm_purpose':'Dividend'},
              {'bm_symbol':'INVALID','bm_date':'bad','bm_purpose':'Financial Results'}]
        events=parse_india_earnings(rows)
        self.assertEqual(len(events),1)
        self.assertEqual(events[0]['region'],'India')
        self.assertEqual(events[0]['timezone'],'Asia/Kolkata')
        self.assertEqual(events[0]['date'],'2026-10-30')
        self.assertEqual(upcoming(events,date(2026,10,31)),[])

    def test_bad_india_payload(self):
        for payload in ({'error':'blocked'},[],[{'bm_purpose':'Dividend'}]):
            with self.assertRaises(ValueError):parse_india_earnings(payload)

    def test_usdinr_metadata(self):
        quote=next(x for x in INSTRUMENTS if x.id=='usdinr')
        self.assertEqual((quote.symbol,quote.currency,quote.timezone),('INR=X','INR','Asia/Kolkata'))
        self.assertEqual(quote.kind,'asset')

    def test_template_sections(self):
        with patch.dict(os.environ,{},clear=True):app=create_app({'TESTING':True})
        with app.test_client() as client:
            body=client.get('/').get_data(as_text=True)
        for text in ('K69 News Report','role="tablist"','id="panel-markets"','id="refresh-news"','id="earnings-region"','mailto:kommasvjc@gmail.com'):
            self.assertIn(text,body)
        self.assertNotIn('MARKET ATLAS',body)
