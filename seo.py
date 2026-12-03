"""Small, provider-independent sitemap and crawler discovery endpoints."""
from xml.etree.ElementTree import Element, SubElement, tostring

from flask import Blueprint, Response, current_app, send_from_directory

seo = Blueprint('seo', __name__)
from dashboard_pages import PAGES

PUBLIC_PATHS = (*(page['path'] for page in PAGES.values()), '/privacy', '/terms', '/disclaimer')


def site_origin():
    # Use the configured website origin, never an untrusted request Host header.
    return current_app.config['ADMIN_ORIGIN'].rstrip('/')


@seo.get('/sitemap.xml')
def sitemap():
    root = Element('urlset', xmlns='http://www.sitemaps.org/schemas/sitemap/0.9')
    for path in PUBLIC_PATHS:
        SubElement(SubElement(root, 'url'), 'loc').text = site_origin() + path
    # Omit lastmod: provider refresh times are not page modification timestamps.
    body = tostring(root, encoding='utf-8', xml_declaration=True)
    return Response(body, content_type='application/xml; charset=utf-8',
                    headers={'Cache-Control': 'public, max-age=3600'})


@seo.get('/robots.txt')
def robots():
    body = ('User-agent: *\nDisallow: /admin\nDisallow: /api/\n\n'
            'Sitemap: ' + site_origin() + '/sitemap.xml\n')
    return Response(body, content_type='text/plain; charset=utf-8',
                    headers={'Cache-Control': 'public, max-age=3600'})


@seo.get('/ads.txt')
def ads_txt():
    return send_from_directory(current_app.root_path, 'ads.txt', mimetype='text/plain')
