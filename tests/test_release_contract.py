"""Public route, delivery and database checks. Never contact any hosting account."""
from pathlib import Path
import tomllib
from unittest import TestCase

ROOT = Path(__file__).resolve().parents[1]


class ReleaseContract(TestCase):
    def test_deployment_targets_stay_separate(self):
        prod = tomllib.loads((ROOT/'cloudflare/wrangler.production.toml').read_text())
        preview = tomllib.loads((ROOT/'cloudflare/wrangler.toml').read_text())
        self.assertEqual(prod['name'], 'news69-worker')
        self.assertEqual(prod['main'], 'production.mjs')
        self.assertEqual(prod['triggers']['crons'], ['* * * * *'])
        for config, role, delivery in [(prod,'production','true'), (preview,'preview','false')]:
            self.assertEqual(config['vars']['NEWS69_RUNTIME_CONTEXT'],role)
            for key in ('EMAIL_DELIVERY_ENABLED','NEWS69_PUBLISH_ENABLED','NEWS69_DELIVERY_CUTOVER_READY'):
                self.assertEqual(config['vars'][key],delivery)
            self.assertEqual(config['d1_databases'][0]['binding'],'NEWS69_STATE')
        self.assertEqual(prod['d1_databases'][0]['database_name'],'news69-state-production')
        self.assertNotEqual(prod['d1_databases'][0]['database_id'],preview['d1_databases'][0]['database_id'])
        self.assertEqual(preview['vars']['NEWS69_TIMER_DEMO'],'true')
        self.assertNotEqual(prod['vars'].get('NEWS69_TIMER_DEMO'),'true')

    def test_public_snapshot_routes_on_static_host(self):
        config = tomllib.loads((ROOT/'netlify.toml').read_text())
        self.assertEqual(config['build']['publish'],'public')
        routes = {row['from']:row for row in config['redirects']}
        for name in ('schedule','news','news/history','news/version','quotes','market-data/version',
                     'weekly','events','telegram','health'):
            path = '/api/'+name
            self.assertEqual(routes[path]['status'],200)
            self.assertEqual(routes[path]['to'],'https://news69-worker.kommasvjc.workers.dev'+path)
        for path in ('/events/', '/commodities/', '/ads.txt'):
            self.assertNotIn('maintenance',routes.get(path,{}).get('to',''))
