"""Week boundaries, actual closing-price baselines, article windows and API tests."""
import os
import unittest
from datetime import date, datetime, timezone
from unittest.mock import patch, Mock
import pandas as pd
from app import create_app
from feeds import Feed
from providers.base import INSTRUMENTS
from providers.yfinance_provider import weekly_change
from services.news import parse_feed
from services.weekly import week_bounds, major_headlines, WeeklyService
from services.cache import MemoryTTLCache

class WeeklyTests(unittest.TestCase):
    def test_complete_week_and_year_boundary(self):
        self.assertEqual(week_bounds(date(2026,10,28)),(date(2026,10,19),date(2026,10,26)))
        self.assertEqual(week_bounds(date(2026,10,26)),(date(2026,10,19),date(2026,10,26)))
        self.assertEqual(week_bounds(date(2026,1,1)),(date(2025,12,22),date(2025,12,29)))

    def test_close_to_close_excludes_current_week(self):
        frame=pd.DataFrame({'Close':[100.,105.,110.,999.]},index=pd.to_datetime(['2026-10-16','2026-10-19','2026-10-23','2026-10-26']).tz_localize('America/New_York'))
        item=weekly_change(frame,INSTRUMENTS[0],date(2026,10,19),date(2026,10,26))
        self.assertAlmostEqual(item['change_percent'],10)
        self.assertEqual(item['baseline_date'],'2026-10-16')
        self.assertEqual(item['end_date'],'2026-10-23')

    def test_missing_baseline_is_not_first_weekday(self):
        frame=pd.DataFrame({'Close':[100.,110.]},index=pd.to_datetime(['2026-10-19','2026-10-23']))
        with self.assertRaises(ValueError):weekly_change(frame,INSTRUMENTS[0],date(2026,10,19),date(2026,10,26))

    def test_holiday_uses_actual_last_close(self):
        frame=pd.DataFrame({'Close':[100.,90.]},index=pd.to_datetime(['2026-10-15','2026-10-22']))
        item=weekly_change(frame,INSTRUMENTS[0],date(2026,10,19),date(2026,10,26))
        self.assertAlmostEqual(item['change_percent'],-10)
        self.assertEqual(item['end_date'],'2026-10-22')

    def test_weekly_article_window_overrides_recent_limit(self):
        raw=b'''<rss version="2.0"><channel><title>Test</title><item><title>Fed changes rates</title><link>https://example.com/old</link><pubDate>Tue, 20 Oct 2026 10:00:00 GMT</pubDate><description>Short excerpt</description></item></channel></rss>'''
        feed=Feed('x','Test','https://example.com','US')
        now=datetime(2026,10,30,tzinfo=timezone.utc)
        with self.assertRaises(ValueError):parse_feed(raw,feed,now)
        items=parse_feed(raw,feed,now,published_after=datetime(2026,10,19,tzinfo=timezone.utc),published_before=datetime(2026,10,26,tzinfo=timezone.utc))
        self.assertEqual(len(items),1)
        with self.assertRaises(ValueError):parse_feed(raw,feed,now,published_after=datetime(2026,10,21,tzinfo=timezone.utc))

    def test_balanced_headlines_and_dedup(self):
        items=[{'headline':f'US stocks market report {i}','url':f'https://example.com/us/{i}','region':'US','published_at':'2026-10-20'} for i in range(8)]
        items += [{'headline':'India markets RBI decision','url':'https://example.com/india','region':'India','published_at':'2026-10-20'}]
        selected=major_headlines(items+items)
        self.assertEqual(sum(x['region']=='US' for x in selected),4)
        self.assertTrue(any(x['region']=='India' for x in selected))

    def test_week_rollover_invalidates_old_report(self):
        cache=MemoryTTLCache();cache.set('weekly',{'period_start':'2026-10-12','status':'ok'},3600)
        service=WeeklyService(cache,Mock())
        with patch('services.weekly.week_bounds',return_value=(date(2026,10,19),date(2026,10,26))),patch.object(service,'load',return_value={'period_start':'2026-10-19','status':'ok'}) as load:
            self.assertEqual(service.snapshot()['period_start'],'2026-10-19')
            self.assertEqual(load.call_count,1)

    def test_weekly_route_cache_and_independent_sections(self):
        with patch.dict(os.environ,{},clear=True):app=create_app({'TESTING':True})
        app.extensions['market_cache'].set('weekly',{'period_start':week_bounds()[0].isoformat(),'status':'degraded','items':[],'markets':[]},3600)
        with app.test_client() as client:
            self.assertEqual(client.get('/api/weekly').status_code,200)
            body=client.get('/').get_data(as_text=True)
            for key in ('panel-assets','panel-horizon','panel-weekly','live-clock'):
                self.assertIn('id="'+key+'"',body)
