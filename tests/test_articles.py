"""Grounding, access restrictions, SSRF protection, async queue and API tests."""
import os
import socket
import threading
import unittest
from unittest.mock import Mock, patch

from app import create_app
from services.articles import (ArticleSummaryService, ArticleUnavailable, DNS_CACHE,
    _get_page, summarize_page, useful_excerpt, validate_url)

HEADLINE = 'Acme profits rise as chip demand grows'
DESCRIPTION = 'Acme reported a 20 percent profit increase, supported by higher chip sales. The company maintained its annual revenue forecast.'
URL = 'https://www.cnbc.com/2026/10/28/acme-profits.html'
HTML = ('<html><head><meta property="og:title" content="' + HEADLINE + '"><meta property="og:description" content="' + DESCRIPTION + '"></head><body><article><h1>' + HEADLINE + '</h1><p>' + DESCRIPTION + '</p></article></body></html>').encode()
ITEM = {'id':'a'*20, 'url':URL, 'headline':HEADLINE, 'summary':'', 'summary_kind':'unavailable', 'source_id':'cnbc'}

class GroundingTests(unittest.TestCase):
    def test_title_repetition_is_never_a_summary(self):
        self.assertFalse(useful_excerpt(HEADLINE, HEADLINE))
        self.assertFalse(useful_excerpt(HEADLINE+' - CNBC', HEADLINE))
        self.assertFalse(useful_excerpt('Enable JavaScript and cookies to continue using this website.', HEADLINE))
        self.assertFalse(useful_excerpt("Moby summary of HCA Healthcare, Inc.'s Q3 2026 earnings call", 'HCA Healthcare, Inc. Q3 2026 Earnings Call Summary'))
        self.assertTrue(useful_excerpt(DESCRIPTION, HEADLINE))

    @patch('services.articles.extract')
    def test_public_description_needs_no_body_extraction(self, extractor):
        result=summarize_page(HTML,HEADLINE,URL)
        self.assertEqual(result['summary_kind'],'article_metadata')
        self.assertIn('20 percent',result['summary'])
        self.assertNotEqual(result['summary'],HEADLINE)
        extractor.assert_not_called()

    @patch('services.articles.extract',return_value=DESCRIPTION+' Orders from data-centre customers remained strong through the quarter.')
    def test_actual_article_sentences_are_selected(self, extractor):
        html=('<html><h1>'+HEADLINE+'</h1><article><p>Body is extracted separately.</p></article></html>').encode()
        result=summarize_page(html,HEADLINE,URL)
        self.assertEqual(result['summary_kind'],'article_extract')
        self.assertIn('20 percent',result['summary'])
        self.assertLessEqual(len(result['summary']),221)
        self.assertLessEqual(len(result['summary'].split()),35)

    @patch('services.articles.extract')
    def test_paywall_is_not_bypassed(self, extractor):
        html=('<html><h1>'+HEADLINE+'</h1><script type="application/ld+json">{"isAccessibleForFree":false}</script><article>Restricted body</article></html>').encode()
        with self.assertRaises(ArticleUnavailable):summarize_page(html,HEADLINE,URL)
        extractor.assert_not_called()

    def test_unrelated_page_is_rejected(self):
        with self.assertRaises(ArticleUnavailable):summarize_page(HTML,'Oil falls as OPEC signals extra supply',URL)

    @patch('services.articles.extract',return_value='Subscribe now for the latest news')
    def test_empty_article_does_not_repeat_title(self, extractor):
        with self.assertRaises(ArticleUnavailable):summarize_page(('<h1>'+HEADLINE+'</h1>').encode(),HEADLINE,URL)

class SafeFetchTests(unittest.TestCase):
    def setUp(self):DNS_CACHE.clear()

    def test_disallowed_hosts_and_ports_stop_before_dns(self):
        urls=['http://127.0.0.1/a','http://169.254.169.254/latest/meta-data','http://localhost/a',
              'https://www.cnbc.com.evil.com/a','https://user:pass@www.cnbc.com/a',
              'file:///etc/passwd','https://www.cnbc.com:22/a','https://www.cnbc.com:bad/a']
        with patch('services.articles.socket.getaddrinfo') as resolver:
            for url in urls:
                with self.subTest(url=url),self.assertRaises(ArticleUnavailable):validate_url(url)
            resolver.assert_not_called()

    def test_private_dns_answers_rejected(self):
        with patch('services.articles.socket.getaddrinfo',return_value=[(socket.AF_INET,socket.SOCK_STREAM,6,'',('10.0.0.1',443))]):
            with self.assertRaises(ArticleUnavailable):validate_url(URL)

    def test_public_dns(self):
        with patch('services.articles.socket.getaddrinfo',return_value=[(socket.AF_INET,socket.SOCK_STREAM,6,'',('93.184.216.34',443))]):
            self.assertEqual(validate_url(URL),URL)

    def test_added_publishers_use_same_public_host_validation(self):
        with patch('services.articles.socket.getaddrinfo',return_value=[(socket.AF_INET,socket.SOCK_STREAM,6,'',('93.184.216.34',443))]):
            for host in ('www.axios.com', 'www.theguardian.com', 'www.bbc.com', 'www.bbc.co.uk', 'www.federalreserve.gov'):
                with self.subTest(host=host):
                    self.assertEqual(validate_url('https://'+host+'/article'), 'https://'+host+'/article')
                    with self.assertRaises(ArticleUnavailable):
                        validate_url('https://'+host+'.evil.com/article')

    def test_redirect_to_internal_address_is_not_followed(self):
        response=Mock(status_code=302,headers={'location':'http://169.254.169.254/latest/meta-data'})
        with patch('services.articles.socket.getaddrinfo',return_value=[(socket.AF_INET,socket.SOCK_STREAM,6,'',('93.184.216.34',443))]),patch('services.articles.BoundedSession') as session:
            session.return_value.__enter__.return_value.get.return_value=response
            with self.assertRaises(ArticleUnavailable):_get_page(URL)
            self.assertEqual(session.return_value.__enter__.return_value.get.call_count,1)

    def test_robots_disallow_stops_article_request(self):
        service=ArticleSummaryService()
        response=Mock(status_code=200,content=b'User-agent: *\nDisallow: /\n',headers={'content-type':'text/plain'})
        try:
            with patch('services.articles.validate_url',side_effect=lambda url:url),patch('services.articles._get_page',return_value=(response,URL)),patch('services.articles.BoundedSession') as session:
                with self.assertRaises(ArticleUnavailable):service._read(URL)
                session.return_value.__enter__.return_value.get.assert_not_called()
        finally:service.close()

class QueueTests(unittest.TestCase):
    def test_publisher_correction_invalidates_cached_brief(self):
        service=ArticleSummaryService(max_workers=1)
        try:
            with patch.object(service,'_resolve',return_value=(HTML,URL)) as resolve:
                service.request(ITEM)
                service.pool.submit(lambda: None).result(timeout=3)
                self.assertEqual(service.request(ITEM)['status'], 'ok')
                changed={**ITEM,'updated_at':'2026-11-03T10:00:00Z'}
                self.assertEqual(service.request(changed)['status'], 'pending')
                service.pool.submit(lambda: None).result(timeout=3)
                self.assertEqual(service.request(changed)['status'], 'ok')
                self.assertEqual(resolve.call_count,2)
        finally:service.close()

    def test_existing_publisher_excerpt_avoids_external_calls(self):
        service=ArticleSummaryService()
        try:
            with patch.object(service,'_resolve') as resolve:
                result=service.request({**ITEM,'summary':DESCRIPTION,'summary_kind':'publisher_excerpt'})
                self.assertEqual(result['status'],'ok');resolve.assert_not_called()
        finally:service.close()

    def test_jobs_coalesce_and_cache_only_short_result(self):
        service=ArticleSummaryService(max_workers=1,max_pending=1)
        started=threading.Event();release=threading.Event()
        def read(item):
            started.set();release.wait(timeout=3)
            return HTML,URL
        try:
            with patch.object(service,'_resolve',side_effect=read) as resolve:
                self.assertEqual(service.request(ITEM)['status'],'pending')
                self.assertTrue(started.wait(timeout=1))
                self.assertEqual(service.request(ITEM)['status'],'pending')
                self.assertEqual(service.request({**ITEM,'url':URL+'?other=1'})['status'],'busy')
                release.set();service.close()
                result=service.request(ITEM)
                self.assertEqual(result['status'],'ok')
                self.assertEqual(resolve.call_count,1)
                self.assertNotIn('article_body',result)
                self.assertNotIn('<html>',str(result))
        finally:release.set();service.close()

    def test_failed_job_is_cached_without_repeated_headline(self):
        service=ArticleSummaryService(max_workers=1)
        try:
            with patch.object(service,'_resolve',side_effect=ArticleUnavailable()) as resolve:
                service.request(ITEM);service.close()
                result=service.request(ITEM)
                self.assertEqual(result['status'],'unavailable')
                self.assertEqual(result['summary'],'')
                self.assertEqual(resolve.call_count,1)
        finally:service.close()

class SummaryApiTests(unittest.TestCase):
    def setUp(self):
        with patch.dict(os.environ,{},clear=True):self.app=create_app({'TESTING':True})
        self.client=self.app.test_client()

    def test_unknown_ids_do_not_allow_arbitrary_urls(self):
        with patch.object(self.app.extensions['market_services']['article_summaries'],'request') as request:
            self.assertEqual(self.client.get('/api/news/'+ITEM['id']+'/summary?url=http://127.0.0.1').status_code,404)
            self.assertEqual(self.client.get('/api/news/invalid/summary').status_code,404)
            request.assert_not_called()

    def test_queued_article_status(self):
        self.app.extensions['market_cache'].set('news',{'items':[ITEM]},300)
        service=self.app.extensions['market_services']['article_summaries']
        with patch.object(service,'request',return_value={'status':'pending'}):
            response=self.client.get('/api/news/'+ITEM['id']+'/summary')
        self.assertEqual(response.status_code,202)
        self.assertEqual(response.json['status'],'pending')

    def test_weekly_articles_supported(self):
        self.app.extensions['market_cache'].set('weekly',{'items':[ITEM]},300)
        service=self.app.extensions['market_services']['article_summaries']
        with patch.object(service,'request',return_value={'status':'ok','summary':DESCRIPTION,'summary_kind':'article_metadata'}):
            response=self.client.get('/api/news/'+ITEM['id']+'/summary')
        self.assertEqual(response.status_code,200)
        self.assertEqual(response.json['summary'],DESCRIPTION)

