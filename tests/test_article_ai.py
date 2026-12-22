"""AI transport, quota fallback, and rendered contact integration checks."""
import json
import unittest
from unittest.mock import patch
from services.article_ai import ArticleAI
from services.articles import ArticleSummaryService
from app import create_app

class ArticleAITests(unittest.TestCase):
    def setUp(self):
        self.config = {'ARTICLE_AI_ENABLED': True, 'ARTICLE_AI_MODEL': 'gemini-2.5-flash-lite',
                       'ARTICLE_AI_DAILY_LIMIT': 1, 'EXTERNAL_TIMEOUT_SECONDS': 8, 'GEMINI_API_KEY': 'test-secret'}
        self.source = {'summary': 'Revenue increased by 20 percent as overseas orders grew, while operating costs declined.',
                       'summary_kind': 'publisher_excerpt', 'source_url': 'https://www.cnbc.com/example'}
        self.title = 'Acme reports earnings'

    def test_success_and_budget(self):
        ai = ArticleAI(self.config)
        output = {'candidates':[{'finishReason':'STOP','content':{'parts':[{'text':self.source['summary']}]}}]}
        with patch('services.article_ai.fetch', return_value=json.dumps(output).encode()) as fetch:
            self.assertEqual(ai.rewrite(self.title, self.source)['summary_kind'], 'ai_summary')
            self.assertEqual(ai.rewrite(self.title, self.source), self.source)
            self.assertEqual(fetch.call_count, 1)
            args = fetch.call_args.kwargs
            self.assertEqual(args['timeout'], 8)
            self.assertNotIn('test-secret', json.dumps(args['json']))

    def test_failure_and_disabled_fallback(self):
        ai = ArticleAI(self.config)
        with patch('services.article_ai.fetch', side_effect=TimeoutError):
            self.assertEqual(ai.rewrite(self.title, self.source), self.source)
        ai.enabled = False
        with patch('services.article_ai.fetch') as fetch:
            self.assertEqual(ai.rewrite(self.title, self.source), self.source)
            fetch.assert_not_called()

    def test_existing_excerpt_uses_ai_without_article_fetch(self):
        ai = ArticleAI(self.config)
        service = ArticleSummaryService(ai=ai)
        with patch.object(ai, 'rewrite', return_value={**self.source, 'summary_kind':'ai_summary'}) as rewrite, patch.object(service, '_resolve') as resolve:
            service._build('test', {**self.source, 'headline':self.title, 'url':self.source['source_url']})
            self.assertEqual(service.cache.get('test')['summary_kind'], 'ai_summary')
            rewrite.assert_called_once()
            resolve.assert_not_called()
        service.close()

    def test_contact_link(self):
        page = create_app({'TESTING':True}).test_client().get('/').get_data(as_text=True)
        self.assertIn('https://t.me/pikinava', page)
        self.assertIn('Open Telegram', page)
