import json
import unittest
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
from unittest.mock import patch
from providers.base import INSTRUMENTS
from providers.nseix_provider import NSEIXProvider
from services.news import NewsService
from services.cache import MemoryTTLCache
from feeds import Feed
from test_services import rss
from app import create_app


class MarketFeedTests(unittest.TestCase):
    def test_new_instrument_units(self):
        instruments={i.id:i for i in INSTRUMENTS}
        self.assertEqual(instruments['silver'].symbol,'SI=F')
        self.assertEqual(instruments['naturalgas'].unit,'USD/MMBtu')
        self.assertEqual(instruments['giftnifty'].timezone,'Asia/Kolkata')

    def test_nearest_valid_futures_not_options(self):
        now=datetime.now(ZoneInfo('Asia/Kolkata'))
        def row(days,price,kind='FUTIDX'):
            return {'SYMBOL':'NIFTY','INSTRUMENTTYPE':kind,'EXPIRYDATE':(now+timedelta(days=days)).strftime('%d-%b-%Y'),
                    'LTT':now.strftime('%d-%b-%Y %H:%M:%S'),'LASTPRICE':str(price),'CHANGE':'5','PERCHANGE':'.1'}
        payload={'MBP_data_Market_Watch':[{'token_data':[row(20,110),row(-1,10),row(2,999,'Index Options'),row(5,100)]}]}
        with patch('providers.nseix_provider.fetch',return_value=json.dumps(payload).encode()):
            value=NSEIXProvider().quote(next(i for i in INSTRUMENTS if i.id=='giftnifty'))
        self.assertEqual(value['price'],100)
        self.assertTrue(value['observed_at'].endswith('+05:30'))
        with patch('providers.nseix_provider.fetch',return_value=b'{}'):
            with self.assertRaises(ValueError):NSEIXProvider().quote(INSTRUMENTS[0])

    def test_conditional_rss_304_reuses_validated_document(self):
        service=NewsService(MemoryTTLCache(),feeds=[]);feed=Feed('x','X','https://example.com/rss','US')
        with patch('services.news.fetch',side_effect=[{'body':rss(),'status':200,'etag':'v1','modified':None},{'status':304}]) as fetch:
            first=service.read_feed(feed);second=service.read_feed(feed)
        self.assertEqual(first,second)
        self.assertEqual(fetch.call_args.kwargs['headers'],{'If-None-Match':'v1'})

    def test_failure_backoff_keeps_cached_headlines(self):
        feed=Feed('x','X','https://example.com/rss','US');service=NewsService(MemoryTTLCache(),feeds=[feed])
        with patch('services.news.fetch',return_value=rss()):old=service.load(None)
        with patch('services.news.fetch',side_effect=OSError()) as fetch:
            failed=service.load(old);again=service.load(failed)
        self.assertEqual(fetch.call_count,1)
        self.assertTrue(again['items'][0]['stale'])
        self.assertGreater(again['sources'][0]['retry_after_seconds'],0)

    def test_admin_checks_require_owner_and_csrf(self):
        app=create_app({'TESTING':True});client=app.test_client()
        self.assertEqual(client.get('/admin/api/sources/health').status_code,401)
        self.assertEqual(client.post('/admin/api/sources/check').status_code,401)
        self.assertEqual(client.post('/admin/api/telegram/source-test',json={'channel':'news69k'}).status_code,401)
