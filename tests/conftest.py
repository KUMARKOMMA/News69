"""All unit and fixture tests use local storage and simulated upstream services."""
import sys


def offline(event, args):
    if event in ('socket.connect', 'socket.getaddrinfo', 'socket.sendto'):
        raise OSError('Network disabled during the offline News69 suite')


sys.addaudithook(offline)

# curl_cffi uses native sockets, outside Python's socket audit events.
# Block that path as well as the two standard HTTP clients before import.
from curl_cffi import requests as curl_requests
from urllib.request import OpenerDirector
from http.client import HTTPConnection


def no_network(*args, **kwargs):
    raise OSError('Use a fixture in place of outbound requests')


curl_requests.Session.request = no_network
OpenerDirector.open = no_network
HTTPConnection.connect = no_network
