from unittest import TestCase
from unittest.mock import patch

from flask import jsonify
from app import create_app


class ReviewedNewsRoutes(TestCase):
    def setUp(self):
        self.app = create_app({'TESTING': True, 'NEWS69_SHARED_NEWS': False})
        self.client = self.app.test_client()

    def test_final_batch_preserves_filters_and_source_total(self):
        rows = [
            {'id': str(i), 'source_id': 'cnbc', 'region': 'India', 'headline': f'Bank earnings {i}',
             'summary': '', 'url': f'https://example.test/{i}', '_duplicate_group': str(i)}
            for i in range(205)
        ]
        outsiders = [dict(rows[0], id='else', region='US'), dict(rows[1], id='other', source_id='reuters')]
        self.app.extensions['market_cache'].set('news', {'items': rows + outsiders, 'sources': [], 'status': 'ok'}, 300)
        query = '/api/news?source=cnbc&region=India&sector=Banking&q=earnings&limit=196&offset='
        first = self.client.get(query + '0').get_json()
        last = self.client.get(query + '196').get_json()
        self.assertEqual((first['total'], len(first['items']), last['offset']), (205, 196, 196))
        self.assertEqual([r['id'] for r in first['items'] + last['items']], [r['id'] for r in rows])
        self.assertEqual(self.client.get(query + '205').get_json()['items'], [])
        for invalid in ['x', '-1']:
            self.assertEqual(self.client.get(query + invalid).status_code, 400)

    def test_weekly_prices_without_headlines_and_shared_story_brief(self):
        payload = {'status': 'degraded', 'markets': [{'end_close': 120}], 'items': []}
        with patch('app.shared_public_feed', side_effect=lambda name: jsonify(payload)), patch.object(
            self.app.extensions['background_reads'], 'snapshot', side_effect=AssertionError('unexpected fallback')
        ):
            self.assertEqual(self.client.get('/api/weekly').get_json()['markets'], payload['markets'])
            item = {'id': '0123456789abcdef0123', 'headline': 'A weekly story', 'url': 'https://example.test/week'}
            payload['items'] = [item]
            self.assertEqual(self.client.get('/api/weekly').get_json()['items'], [item])
            with patch.object(self.app.extensions['market_services']['article_summaries'], 'request',
                              return_value={'status': 'ok', 'summary': 'A weekly brief'}) as request_summary:
                self.assertEqual(self.client.get('/api/news/' + item['id'] + '/summary').get_json()['summary'], 'A weekly brief')
                request_summary.assert_called_once_with(item)

    def test_weekly_brief_after_an_instance_restart(self):
        item = {'id': '0123456789abcdef0123', 'headline': 'A weekly story', 'url': 'https://example.test/week'}
        endpoint = f"/api/news/{item['id']}/summary?section=weekly"
        with patch('app.shared_public_feed', side_effect=lambda name: jsonify(status='ok', items=[item])) as upstream, patch.object(
            self.app.extensions['market_services']['article_summaries'], 'request', return_value={'status': 'ok'}
        ) as brief:
            for _ in range(2):
                self.assertEqual(self.client.get(endpoint).status_code, 200)
            self.assertEqual(brief.call_count, 2)
            upstream.assert_called_once_with('weekly')

    def test_locate_uses_filtered_order_before_slicing_and_finds_publisher_copies(self):
        rows = [
            {'id': str(i), 'source_id': 'cnbc', 'region': 'India', 'headline': f'Bank earnings {i}',
             'summary': '', 'url': f'https://example.test/{i}', '_duplicate_group': str(i)}
            for i in range(1, 459)
        ]
        duplicate = dict(rows[1], id='other', source_id='reuters')
        outside = dict(rows[0], id='us', region='US', _duplicate_group='us')
        self.app.extensions['market_cache'].set('news', {
            'items': [outside, *rows, duplicate], 'sources': [], 'status': 'ok'
        }, 300)
        path = '/api/news?region=India&sector=Banking&q=earnings&limit=196'
        for article in (1, 196, 197, 422, 458):
            data = self.client.get(path + f'&locate={article}').get_json()
            self.assertEqual((len(data['items']), data['story_index'], data['total']), (196, article - 1, 458))
        data = self.client.get(path + '&locate=other').get_json()
        self.assertEqual((data['story_index'], data['story_source']), (-1, 'reuters'))
        self.assertEqual(self.client.get(path + '&locate=other&source=reuters').get_json()['story_index'], 0)
        self.assertEqual(self.client.get(path + '&locate=expired').get_json()['story_index'], -1)
        self.assertNotIn('story_index', self.client.get(path).get_json())
        self.assertEqual(self.client.get(path + '&locate=' + 'a' * 81).status_code, 400)

    def test_history_accepts_an_exact_story_filter(self):
        with patch.object(self.app.extensions['news_history'], 'query', return_value={'items': [], 'total': 0}) as query:
            self.assertEqual(self.client.get('/api/news/history?story=story-422&limit=1').status_code, 200)
            query.assert_called_once_with({'story': 'story-422', 'limit': '1'})
            self.assertEqual(self.client.get('/api/news/history?story=bad%20id').status_code, 400)
            query.assert_called_once()
