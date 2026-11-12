"""Public response validators must not hide edits, expiry, or failures."""
import gzip
import unittest
from flask import Flask, jsonify
from services.bandwidth import optimize_response

class BandwidthTests(unittest.TestCase):
    def setUp(self):
        self.app = Flask(__name__, static_folder=None)
        self.value = {'status':'ok', 'items':[{'id':'1','text':'news '*500}],
                      'updated_at':'first', 'cache':{'updated_at':'version-1','age_seconds':1}}
        self.code = 200
        @self.app.get('/api/telegram', endpoint='api.telegram')
        def feed():
            return jsonify(self.value), self.code
        @self.app.get('/admin/check')
        def private():
            response = jsonify(secret='private '*500)
            response.headers['Cache-Control'] = 'no-store'
            return response
        @self.app.get('/static/app.js', endpoint='static')
        def asset():
            response = self.app.response_class('const item = 1;\\n' * 200, mimetype='application/javascript')
            response.set_etag('asset-version')
            return response
        self.app.after_request(optimize_response)
        self.client = self.app.test_client()

    def test_unchanged_timestamps_are_small_304_but_deletions_are_not(self):
        first = self.client.get('/api/telegram')
        self.value['updated_at'] = 'second'
        self.value['cache'] = {'updated_at':'version-2', 'age_seconds':3}
        same = self.client.get('/api/telegram', headers={'If-None-Match':first.headers['ETag']})
        self.assertEqual(same.status_code, 304)
        self.assertEqual(same.data, b'')
        self.assertEqual(same.headers['X-Snapshot-Version'], 'version-2')
        self.value['items'] = []
        deleted = self.client.get('/api/telegram', headers={'If-None-Match':first.headers['ETag']})
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(deleted.json['items'], [])

    def test_edits_and_failures_never_reuse_old_body(self):
        first = self.client.get('/api/telegram')
        self.value['items'][0]['text'] = 'edited'
        edited = self.client.get('/api/telegram', headers={'If-None-Match':first.headers['ETag']})
        self.assertEqual(edited.status_code, 200)
        self.value = {'status':'unavailable','items':[]}
        self.code = 503
        failed = self.client.get('/api/telegram', headers={'If-None-Match':edited.headers['ETag']})
        self.assertEqual(failed.status_code, 503)
        self.assertNotIn('ETag', failed.headers)

    def test_versioned_static_files_are_cached_and_gzip_tags_are_weak(self):
        response = self.client.get('/static/app.js?v=1', headers={'Accept-Encoding':'gzip'})
        self.assertIn('immutable', response.headers['Cache-Control'])
        self.assertEqual(response.headers['Content-Encoding'], 'gzip')
        self.assertTrue(response.headers['ETag'].startswith('W/'))
        plain = self.client.get('/static/app.js')
        self.assertIn('max-age=3600', plain.headers['Cache-Control'])

    def test_gzip_and_private_login_exclusion(self):
        raw = self.client.get('/api/telegram')
        packed = self.client.get('/api/telegram', headers={'Accept-Encoding':'gzip'})
        self.assertEqual(gzip.decompress(packed.data), raw.data)
        self.assertLess(len(packed.data), len(raw.data))
        self.assertIn('Accept-Encoding', packed.headers['Vary'])
        denied = self.client.get('/api/telegram', headers={'Accept-Encoding':'gzip;q=0'})
        self.assertNotIn('Content-Encoding', denied.headers)
        private = self.client.get('/admin/check', headers={'Accept-Encoding':'gzip'})
        self.assertNotIn('Content-Encoding', private.headers)
        self.assertNotIn('ETag', private.headers)
        self.assertEqual(private.headers['Cache-Control'], 'no-store')

if __name__ == '__main__':
    unittest.main()
