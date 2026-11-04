"""Fetch owner-added feeds over verified HTTPS with public-address pinning."""
import http.client
import ipaddress
import socket
import ssl
from concurrent.futures import ThreadPoolExecutor
from time import monotonic
from urllib.parse import urlsplit, urljoin

MAX_BYTES=3*1024*1024
_RESOLVER=ThreadPoolExecutor(max_workers=4,thread_name_prefix="feed-dns")


def public_target(url):
    parsed=urlsplit(url)
    if parsed.scheme!='https' or not parsed.hostname or parsed.username or parsed.password or parsed.fragment or parsed.port not in (None,443):
        raise ValueError('Use a public HTTPS URL without credentials or fragments')
    host=parsed.hostname
    addresses={item[4][0] for item in _RESOLVER.submit(socket.getaddrinfo,host,443,type=socket.SOCK_STREAM).result(timeout=2)}
    if not addresses or any(not ipaddress.ip_address(address).is_global for address in addresses):
        raise ValueError('Private, local and reserved network destinations are blocked')
    return parsed,sorted(addresses)[0]


class PinnedHTTPS(http.client.HTTPSConnection):
    def __init__(self,host,address,timeout):
        super().__init__(host,timeout=timeout,context=ssl.create_default_context());self.address=address
    def connect(self):
        raw=socket.create_connection((self.address,443),self.timeout)
        try:self.sock=self._context.wrap_socket(raw,server_hostname=self.host)
        except Exception:raw.close();raise


def fetch_managed_feed(url,timeout=8,*,headers=None,return_response=False):
    deadline=monotonic()+min(timeout,8)
    for _ in range(4):
        parsed,address=public_target(url)
        remaining=deadline-monotonic()
        if remaining<=0:raise TimeoutError('Feed check timed out')
        connection=PinnedHTTPS(parsed.hostname,address,remaining)
        try:
            target=parsed.path or '/'
            if parsed.query:target+='?'+parsed.query
            request_headers={'User-Agent':'News69FeedReader/1.0','Accept':'application/rss+xml, application/atom+xml, application/xml, text/xml','Accept-Encoding':'identity'}
            request_headers.update({k:v for k,v in (headers or {}).items() if k in ('If-None-Match','If-Modified-Since')})
            connection.request('GET',target,headers=request_headers)
            response=connection.getresponse()
            if response.status in (301,302,303,307,308):
                location=response.getheader('Location')
                if not location:raise ValueError('Invalid feed redirect')
                url=urljoin(url,location);continue
            if response.status==304 and return_response:
                return {'body':b'', 'status':304, 'etag':response.getheader('ETag'), 'modified':response.getheader('Last-Modified')}
            if response.status!=200:raise ValueError('Feed returned HTTP '+str(response.status))
            chunks=[];size=0
            while True:
                remaining=deadline-monotonic()
                if remaining<=0:raise TimeoutError('Feed check timed out')
                if connection.sock:connection.sock.settimeout(remaining)
                chunk=response.read1(65536)
                if not chunk:break
                size+=len(chunk)
                if size>MAX_BYTES:raise ValueError('Feed exceeds 3 MB')
                chunks.append(chunk)
            body=b''.join(chunks)
            if return_response:
                return {'body':body, 'status':200, 'etag':response.getheader('ETag'), 'modified':response.getheader('Last-Modified')}
            return body
        finally:connection.close()
    raise ValueError('Too many feed redirects')

