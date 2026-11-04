"""Burst reads coalesce into bounded provider jobs."""
from concurrent.futures import ThreadPoolExecutor
from threading import Event
import time
import unittest
from services.background import BackgroundReads

class SlowService:
    ttl=60
    def __init__(self):self.release=Event();self.started=Event();self.calls=0
    def snapshot(self):
        self.calls+=1;self.started.set();self.release.wait(3)
        return {'status':'ok','quotes':[{'price':10}]}

class BackgroundTests(unittest.TestCase):
    def test_hundred_readers_one_provider_job(self):
        service=SlowService();worker=BackgroundReads({'quotes':service})
        try:
            start=time.monotonic()
            with ThreadPoolExecutor(max_workers=20) as pool:
                results=list(pool.map(lambda _:worker.snapshot('quotes'),range(100)))
            self.assertLess(time.monotonic()-start,1)
            self.assertTrue(all(r['status']=='pending' for r in results))
            self.assertTrue(service.started.wait(1));self.assertEqual(service.calls,1)
        finally:service.release.set()
        deadline=time.monotonic()+2
        while worker.status()['active'] and time.monotonic()<deadline:time.sleep(.005)
        self.assertEqual(worker.snapshot('quotes')['status'],'ok');self.assertEqual(service.calls,1)

    def test_worker_cap_and_stale_while_refreshing(self):
        a,b=SlowService(),SlowService();worker=BackgroundReads({'a':a,'b':b},workers=1)
        try:
            worker.snapshot('a');self.assertTrue(a.started.wait(1))
            self.assertEqual(worker.snapshot('b')['status'],'pending');self.assertEqual(b.calls,0)
            worker.results['a']=({'status':'ok','quotes':[{'price':9}]},0)
            value=worker.snapshot('a');self.assertTrue(value['refreshing']);self.assertTrue(value['quotes'][0]['stale'])
        finally:a.release.set();b.release.set()
