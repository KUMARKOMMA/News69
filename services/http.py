"""Shared bounded HTTP transport, including yfinance's internal requests."""

import logging
from urllib.parse import urlsplit

from curl_cffi import requests

log = logging.getLogger(__name__)
MAX_BYTES = 3 * 1024 * 1024


class BoundedSession(requests.Session):
    """curl's timeout is a total per-request limit, not only a socket read limit."""

    def __init__(self, timeout=8, *, max_timeout=8):
        super().__init__(impersonate="chrome")
        self.request_timeout = min(max(float(timeout), 0.1), max(float(max_timeout), 0.1))

    def request(self, method, url, **kwargs):
        # Never log query strings, authorization headers, or response bodies.
        label = urlsplit(url).hostname or "unknown"
        chunks = []
        size = 0

        def collect(chunk):
            nonlocal size
            size += len(chunk)
            if size > MAX_BYTES:
                return 0  # Abort libcurl's write callback.
            chunks.append(chunk)
            return len(chunk)

        kwargs.update(timeout=self.request_timeout, content_callback=collect,
                      max_redirects=3, stream=False)
        log.debug("External request %s %s", method, label)
        try:
            response = super().request(method, url, **kwargs)
            response.content = b"".join(chunks)
            if size > MAX_BYTES:
                raise ValueError("Response exceeded size limit")
            if response.status_code >= 400:
                log.warning("External HTTP %s from %s", response.status_code, label)
            return response
        except Exception as error:
            log.warning("External request failed: %s (%s)", label, type(error).__name__)
            raise


def fetch(url, *, timeout=8, max_timeout=8, method="GET", return_response=False, **kwargs):
    """Return bounded response bytes; callers parse and handle provider failures."""
    with BoundedSession(timeout, max_timeout=max_timeout) as session:
        response = session.request(method, url, **kwargs)
        response.raise_for_status()
        if return_response:
            return {'body': response.content, 'status': response.status_code,
                    'etag': response.headers.get('ETag'), 'modified': response.headers.get('Last-Modified')}
        return response.content

