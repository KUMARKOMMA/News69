"""Background archive delivery and bounded seven-day history queries."""
from collections import OrderedDict
import logging
from threading import Lock, Thread
from time import sleep, monotonic
from urllib.parse import urlencode
from services.admin_settings import bridge

log=logging.getLogger(__name__)


class NewsHistoryService:
    def __init__(self,config):
        self.config=config;self.pending=OrderedDict();self.lock=Lock();self.running=False
    def submit(self,items):
        if not self.config.get('NEWS69_ADMIN_BRIDGE_SECRET'):return
        with self.lock:
            for item in items:
                if not item.get('url') or len(item['url'])>2048:continue
                key=(item['source_id'],item['url'])
                self.pending[key]={k:item.get(k) for k in ('source_id','source','headline','summary','url','region','published_at')}
                while len(self.pending)>6000:self.pending.popitem(last=False)
            if self.running or not self.pending:return
            self.running=True
        Thread(target=self._deliver,name='news-history-delivery',daemon=True).start()
    def _deliver(self):
        failures=0
        while True:
            with self.lock:
                if not self.pending:self.running=False;return
                batch=list(self.pending.items())[:40]
            try:
                bridge(self.config,'history',method='POST',payload={'items':[item for _,item in batch]})
                with self.lock:
                    for key,item in batch:
                        if self.pending.get(key)==item:self.pending.pop(key,None)
                failures=0
            except Exception as error:
                failures+=1;log.warning('News archive delivery temporarily unavailable (%s)',type(error).__name__)
                # Retain a bounded retry queue independently of headline serving.
                sleep(min(60,5*failures))
    def query(self,params):
        return bridge(self.config,'history?'+urlencode(params))
