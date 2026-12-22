"""Check the current read-only Render-to-Worker feed boundary without network."""
from io import BytesIO
import json
from unittest import TestCase
from unittest.mock import patch
from urllib.error import URLError
from app import create_app


class TelegramBandwidthTests(TestCase):
    def setUp(self):
        self.client = create_app({'TESTING':True}).test_client()

    def test_page_and_version_forward_only_allowed_parameters(self):
        rows = [{'id':str(i)} for i in range(21,26)]
        with patch('app.urlopen', side_effect=[BytesIO(b'{"version":"v1"}'),
                    BytesIO(json.dumps({'items':rows,'total':25,'version':'v1'}).encode())]) as read:
            meta = self.client.get('/api/telegram/version').json
            self.assertNotIn('items', meta)
            page = self.client.get('/api/telegram?page=3&refresh=1', headers={'Authorization':'private'}).json
            self.assertEqual(page['items'], rows)
            self.assertEqual(page['version'], meta['version'])
            first, last = [call.args[0] for call in read.call_args_list]
            self.assertTrue(first.full_url.endswith('/api/telegram/version'))
            self.assertTrue(last.full_url.endswith('/api/telegram?page=3'))
            self.assertIsNone(last.get_header('Authorization'))

    def test_edits_deletions_and_invalid_page(self):
        replies = [BytesIO(json.dumps({'items':items}).encode()) for items in (
            [{'id':'1','text':'original'}], [{'id':'1','text':'edited'}], [])]
        with patch('app.urlopen', side_effect=replies) as read:
            for expected in ('original','edited',None):
                rows = self.client.get('/api/telegram?page=1').json['items']
                self.assertEqual(rows[0]['text'] if rows else None, expected)
            for param in ['nope','0','-2']:
                self.assertEqual(self.client.get('/api/telegram?page='+param).status_code,400)
            self.assertEqual(read.call_count, 3)

    def test_unavailable_version_does_not_expose_old_posts(self):
        with patch('app.urlopen', side_effect=URLError('fixture outage')):
            response = self.client.get('/api/telegram/version')
            self.assertEqual(response.status_code,503)
            self.assertNotIn('items',response.json)
            self.assertNotIn('ETag',response.headers)
