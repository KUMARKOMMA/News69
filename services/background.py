"""Bounded background reads; HTTP threads never wait for a provider refresh."""
import logging
from threading import Lock, Semaphore, Thread
from time import monotonic

log = logging.getLogger(__name__)


class BackgroundReads:
    def __init__(self, services, workers=3):
        self.services = services
        self.slots = Semaphore(workers)
        self.lock = Lock()
        self.running = set()
        self.results = {}
        self.retry_after = {}

    def snapshot(self, name):
        service = self.services[name]
        if hasattr(service, 'key'):
            value = service.cache.get(service.key)
            if value is not None:
                result = service._envelope(value)
                if name == 'events':
                    from services.events import upcoming
                    result['events'] = upcoming(result.get('events', []))
                return result
        # Scheduled jobs also write the service cache directly. Serve that saved
        # snapshot immediately even after TTL expiry, while one worker refreshes it.
        saved = None
        if hasattr(service, 'key'):
            value = service.cache.get(service.key, allow_stale=True)
            if value is not None:
                saved = service._envelope(value)
        with self.lock:
            cached = (saved, 0) if saved is not None else self.results.get(name)
            fresh = cached and not hasattr(service, 'key') and monotonic() < cached[1]
            if not fresh and name not in self.running and monotonic() >= self.retry_after.get(name, 0):
                if self.slots.acquire(blocking=False):
                    self.running.add(name)
                    try:
                        Thread(target=self._refresh, args=(name,), daemon=True,
                               name='background-' + name).start()
                    except Exception:
                        self.running.remove(name)
                        self.slots.release()
                        raise
            refreshing = name in self.running or not fresh
            if cached:
                result = {**cached[0], 'refreshing': refreshing}
                if refreshing:
                    result['stale'] = True
                    result['note'] = 'Showing cached data while the latest data loads.'
                    if 'quotes' in result:
                        result['quotes'] = [{**q, 'stale': True} for q in result['quotes']]
                if name == 'events':
                    from services.events import upcoming
                    result['events'] = upcoming(result.get('events', []))
                if hasattr(service, 'key'):
                    result['cache'] = service.cache.inspect(service.key)
                return result
            return {'status': 'pending', 'refreshing': True, 'retry_after_seconds': 2,
                    'note': 'Loading latest data in the background.'}

    def _refresh(self, name):
        try:
            service = self.services[name]
            result = service.snapshot()
            ttl = min(getattr(service, 'ttl', 300), 30) if result.get('status') == 'unavailable' else getattr(service, 'ttl', 300)
            with self.lock:
                self.results[name] = (result, monotonic() + ttl)
        except Exception as exc:
            log.warning('Background %s refresh failed (%s)', name, type(exc).__name__)
            with self.lock:
                self.retry_after[name] = monotonic() + 15
        finally:
            with self.lock:
                self.running.discard(name)
            self.slots.release()

    def status(self):
        with self.lock:
            return {'active': sorted(self.running), 'cached': sorted(self.results), 'scope': 'process'}
