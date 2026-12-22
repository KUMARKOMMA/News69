"""Read the scheduler's saved headlines without triggering publisher collection."""

import json
from datetime import datetime
from threading import Lock, Thread
from time import monotonic
from urllib.error import HTTPError
from urllib.request import Request, urlopen


SNAPSHOT_URL = 'https://news69-worker.kommasvjc.workers.dev/api/news/snapshot'
MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024
SYNC_INTERVAL_SECONDS = 60


def snapshot_timestamp(snapshot, field="updated_at"):
    try:
        stamp = datetime.fromisoformat(snapshot[field])
        return stamp.timestamp() if stamp.tzinfo else 0
    except (KeyError, TypeError, ValueError, OverflowError, OSError):
        return 0


class SharedNews:
    def __init__(self, news, logger):
        self.news = news
        self.logger = logger
        self.lock = Lock()
        self.retry_after = 0
        self.scheduled_version = ''

    def sync(self, *, wait=0, scheduled_version=''):
        self._start_sync(scheduled_version)
        if wait and self.lock.acquire(timeout=wait):
            self.lock.release()

    def _start_sync(self, scheduled_version):
        if not self.lock.acquire(blocking=False):
            return
        now = monotonic()
        if now < self.retry_after and scheduled_version <= self.scheduled_version:
            self.lock.release()
            return
        self.scheduled_version = max(scheduled_version, self.scheduled_version)
        self.retry_after = now + SYNC_INTERVAL_SECONDS
        try:
            Thread(target=self._refresh, name='shared-news-snapshot', daemon=True).start()
        except RuntimeError:
            self.lock.release()
            self.logger.warning('Could not start a shared news snapshot read')

    def _refresh(self):
        try:
            request = Request(SNAPSHOT_URL, headers={
                'Accept': 'application/json',
                'User-Agent': 'News69-Kumar2/1.0',
            })
            with urlopen(request, timeout=self.news.timeout) as response:
                body = response.read(MAX_SNAPSHOT_BYTES + 1)
            if len(body) > MAX_SNAPSHOT_BYTES:
                raise ValueError('Shared news snapshot exceeds the size limit')
            snapshot = json.loads(body)
            if not isinstance(snapshot, dict) or snapshot.get('status') not in ('ok', 'degraded'):
                raise ValueError('Shared news snapshot is unavailable')
            if not isinstance(snapshot.get('items'), list) or not snapshot['items']:
                raise ValueError('Shared news snapshot is empty')
            if not isinstance(snapshot.get('sources'), list):
                raise ValueError('Shared news snapshot has no source metadata')
            timestamp = snapshot_timestamp(snapshot)
            if not timestamp:
                raise ValueError('Shared news snapshot has no usable timestamp')
            with self.news.lock:
                current = self.news.cache.get(self.news.key, allow_stale=True) or {}
                # On a total feed outage the successful update time stays fixed.
                # Accept newer failure metadata without advancing that time.
                current_stamp = snapshot_timestamp(current)
                newer_attempt = (snapshot_timestamp(snapshot, 'last_attempt_at') >
                                 snapshot_timestamp(current, 'last_attempt_at'))
                if timestamp > current_stamp or (timestamp == current_stamp and newer_attempt):
                    self.news.cache.set(self.news.key, snapshot, self.news.ttl)
        except HTTPError as error:
            self.logger.warning('Shared news snapshot HTTP %d; retaining saved headlines', error.code)
        except (OSError, ValueError) as error:
            self.logger.warning('Shared news snapshot unavailable (%s); retaining saved headlines',
                                type(error).__name__)
        finally:
            self.lock.release()
