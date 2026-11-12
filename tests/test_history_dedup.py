"""Archive deduplication only suppresses successfully acknowledged content."""
import unittest
from unittest.mock import patch
from services.history import NewsHistoryService

class HistoryDedupTests(unittest.TestCase):
    def setUp(self):
        self.item = {'source_id':'test','source':'Test','url':'https://example.com/1',
                     'headline':'Original','summary':'Brief','region':'US','published_at':'2026-11-05'}
        self.service = NewsHistoryService({'NEWS69_ADMIN_BRIDGE_SECRET':'configured'})

    def deliver(self, item):
        with patch('services.history.Thread'):
            self.service.submit([item])
        self.service._deliver()

    def test_new_edited_and_daily_retention(self):
        with patch('services.history.bridge') as bridge, patch('services.history.monotonic', return_value=100):
            self.deliver(self.item)
            self.deliver(self.item)
            self.assertEqual(bridge.call_count, 1)
            changed = {**self.item, 'summary':'Edited brief'}
            self.deliver(changed)
            self.assertEqual(bridge.call_count, 2)
            with patch('services.history.monotonic', return_value=86501):
                self.deliver(changed)
            self.assertEqual(bridge.call_count, 3)

    def test_failure_retries_before_acknowledging(self):
        calls = []
        def upstream(*args, **kwargs):
            calls.append(kwargs['payload'])
            if len(calls) == 1:
                self.assertFalse(self.service.acknowledged)
                raise RuntimeError('temporary outage')
            return {'ok':True}
        with patch('services.history.bridge', side_effect=upstream), patch('services.history.sleep'):
            self.deliver(self.item)
            self.assertEqual(len(calls), 2)
            self.assertFalse(self.service.pending)
            self.assertTrue(self.service.acknowledged)

    def test_edit_arriving_during_delivery_is_not_dropped(self):
        calls = []
        changed = {**self.item, 'headline':'Edited during upload'}
        def upstream(*args, **kwargs):
            calls.append(kwargs['payload']['items'][0]['headline'])
            if len(calls) == 1:
                self.service.submit([changed])
            return {'ok':True}
        with patch('services.history.bridge', side_effect=upstream):
            self.deliver(self.item)
        self.assertEqual(calls, ['Original', 'Edited during upload'])
        self.assertFalse(self.service.pending)

if __name__ == '__main__':
    unittest.main()
