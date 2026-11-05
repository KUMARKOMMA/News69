"""Conditional public snapshots, gzip responses, and versioned static caching."""
import gzip
import hashlib
import json
from flask import request

SNAPSHOTS = {'api.news', 'api.quotes', 'api.events', 'api.weekly', 'api.telegram'}
VOLATILE = {'cache', 'updated_at', 'last_attempt_at', 'checked_at', 'cron_completed_at'}
SOURCE_CLOCKS = {'checked_at', 'last_success_at', 'last_attempt_at', 'retry_after_seconds'}


def snapshot_signature(payload):
    # Compare content, not cache ages or successful check timestamps.
    stable = {key: value for key, value in payload.items() if key not in VOLATILE}
    if isinstance(stable.get('sources'), list):
        stable['sources'] = [{k: v for k, v in source.items() if k not in SOURCE_CLOCKS}
                             for source in stable['sources']]
    return hashlib.sha256(json.dumps(stable, sort_keys=True, ensure_ascii=False,
                                    separators=(',', ':')).encode()).hexdigest()


def optimize_response(response):
    # Login, owner APIs and authenticated tasks retain their no-store policy.
    if request.path.startswith('/admin') or request.path.startswith('/api/tasks/') or request.path.startswith('/api/email/') or request.path.startswith('/email/'):
        return response
    static = request.endpoint == 'static'
    if static:
        response.vary.add('Accept-Encoding')
        versioned = bool(request.args.get('v')) and request.path.endswith(('.css', '.js'))
        response.headers['Cache-Control'] = ('public, max-age=31536000, immutable'
                                              if versioned else 'public, max-age=3600, must-revalidate')
    if request.method != 'GET' or response.status_code != 200:
        return response
    public = response.is_json or request.endpoint in ('web.index', 'web.legal_page')
    compressible = public or (static and response.mimetype in (
        'text/css', 'text/javascript', 'application/javascript', 'image/svg+xml'))
    if compressible:
        response.vary.add('Accept-Encoding')
    if request.endpoint in SNAPSHOTS and response.is_json:
        payload = response.get_json()
        if isinstance(payload, dict) and payload.get('status') not in ('pending', 'unavailable') and not payload.get('refreshing'):
            signature = snapshot_signature(payload)
            response.set_etag(signature, weak=True)
            response.headers['Cache-Control'] = 'private, no-cache, must-revalidate'
            version = (payload.get('cache') or {}).get('updated_at')
            if version:
                response.headers['X-Snapshot-Version'] = version
            for key, header in [('updated_at', 'X-Updated-At'), ('cron_completed_at', 'X-Scheduled-At')]:
                if payload.get(key):
                    response.headers[header] = payload[key]
            if request.if_none_match.contains_weak(signature):
                response.status_code = 304
                response.set_data(b'')
                return response
    if compressible and request.accept_encodings['gzip'] > 0 and not response.headers.get('Content-Encoding') and 'Content-Range' not in response.headers:
        response.direct_passthrough = False
        raw = response.get_data()
        if len(raw) >= 1024:
            packed = gzip.compress(raw, compresslevel=5, mtime=0)
            if len(packed) < len(raw):
                response.set_data(packed)
                response.headers['Content-Encoding'] = 'gzip'
                tag, weak = response.get_etag()
                if tag and not weak:
                    response.set_etag(tag, weak=True)
    return response
