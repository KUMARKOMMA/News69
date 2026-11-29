"""Background archive delivery and bounded seven-day history queries."""
from collections import OrderedDict
import logging
import hashlib
import json
from threading import Lock, Thread
from time import sleep, monotonic
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from werkzeug.exceptions import BadRequest, ServiceUnavailable
from services.admin_settings import bridge

log=logging.getLogger(__name__)


class NewsHistoryService:
    def __init__(self,config):
        self.config=config;self.pending=OrderedDict();self.lock=Lock();self.running=False
        self.acknowledged=OrderedDict()
    def submit(self,items):
        if not self.config.get('NEWS69_ADMIN_BRIDGE_SECRET'):return
        with self.lock:
            for item in items:
                if not item.get('url') or len(item['url'])>2048:continue
                key=(item['source_id'],item['url'])
                record={k:item.get(k) for k in ('source_id','source','headline','summary','url','region','published_at')}
                sent=self.acknowledged.get(key)
                # Only acknowledged uploads may suppress a retry. Refresh retention daily.
                if key not in self.pending and sent and sent[0]==self.fingerprint(record) and monotonic()-sent[1]<86400:
                    continue
                self.pending[key]=record
                while len(self.pending)>6000:self.pending.popitem(last=False)
            if self.running or not self.pending:return
            self.running=True
        Thread(target=self._deliver,name='news-history-delivery',daemon=True).start()
    @staticmethod
    def fingerprint(record):
        return hashlib.sha256(json.dumps(record,sort_keys=True,ensure_ascii=False,separators=(',',':')).encode()).hexdigest()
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
                        self.acknowledged[key]=(self.fingerprint(item),monotonic())
                        self.acknowledged.move_to_end(key)
                        if self.pending.get(key)==item:self.pending.pop(key,None)
                    while len(self.acknowledged)>6000:self.acknowledged.popitem(last=False)
                failures=0
            except Exception as error:
                failures+=1;log.warning('News archive delivery temporarily unavailable (%s)',type(error).__name__)
                # Retain a bounded retry queue independently of headline serving.
                sleep(min(60,5*failures))
    def wait_until_idle(self,timeout=90):
        """Wait in the scheduler worker for queued database writes to be acknowledged."""
        deadline=monotonic()+timeout
        while True:
            with self.lock:
                if not self.pending and not self.running:return True
            if monotonic()>=deadline:return False
            sleep(min(0.1,max(0,deadline-monotonic())))
    def query(self, params):
        url = 'https://news69-worker.kommasvjc.workers.dev/api/news/history'
        if params:
            url += '?' + urlencode(params)
        request = Request(url, headers={'Accept': 'application/json', 'User-Agent': 'News69-Kumar2/1.0'})
        try:
            with urlopen(request, timeout=8) as response:
                archive = json.load(response)
        except HTTPError as error:
            if error.code == 400:
                raise BadRequest('Invalid archive filter') from error
            raise ServiceUnavailable('News archive is temporarily unavailable') from error
        except (URLError, OSError, ValueError) as error:
            raise ServiceUnavailable('News archive is temporarily unavailable') from error
        if not isinstance(archive, dict) or not isinstance(archive.get('items'), list) or 'total' not in archive:
            raise ServiceUnavailable('News archive returned an incomplete response')
        return archive

