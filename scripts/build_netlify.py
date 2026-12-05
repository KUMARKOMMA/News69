"""Render the existing Jinja pages to Netlify's static publish directory."""

from __future__ import annotations

import json
import os
import shutil
import sys
from pathlib import Path

from flask import Blueprint, Flask, render_template

# Netlify runs this as ``python scripts/build_netlify.py``.
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from dashboard_pages import ORIGIN, PAGES as DASHBOARD_PAGES
from feeds import get_feeds
from legal import CONTACT, PAGES, UPDATED

DEFAULT_SETTINGS = {
    "name": "News 69", "contact": "Kumar", "email": "kommasvjc@gmail.com",
    "telegram_url": "https://t.me/pikinava", "theme": "dark", "news_seconds": 300,
    "quotes_seconds": 60, "telegram_seconds": 10, "new_badge_seconds": 5,
    "tab_labels": {"news": "Latest news", "markets": "Markets & indices", "assets": "COMMODITIES",
                    "horizon": "EVENTS", "weekly": "Last Week", "telegram": "Telegram", "contact": "Contact Us"},
    "saved_news": True, "ai_summary": True, "rss_images_enabled": False, "news_alerts_enabled": False, "dashboard_motion_enabled": True, "tab_themes_enabled": True,
    "notice": "Not investment advice. Market information is for education and general information only. Verify sources before making financial decisions.",
}

PUBLIC = ROOT / "public"


def main() -> None:
    if PUBLIC.exists():
        shutil.rmtree(PUBLIC)
    app = Flask(__name__, template_folder=str(ROOT / "templates"), static_folder=str(ROOT / "static"))
    web = Blueprint("web", __name__)
    web.add_url_rule("/", endpoint="index", view_func=lambda: "")
    web.add_url_rule("/<page>", endpoint="legal_page", view_func=lambda page: "")
    app.register_blueprint(web)
    direct = Blueprint("direct_admin", __name__)
    direct.add_url_rule("/admin/login", endpoint="login_page", view_func=lambda: "")
    direct.add_url_rule("/admin/api/password-session", endpoint="password_session", view_func=lambda: "")
    app.register_blueprint(direct)
    defaults = {**DEFAULT_SETTINGS}
    analytics_id = os.getenv("GOOGLE_ANALYTICS_ID", "G-X67QQ3T58D").strip()
    policies = {
        slug: "\n\n".join([page["title"], page["intro"]] + [heading + "\n" + "\n\n".join(paragraphs) for heading, paragraphs in page["sections"]])
        for slug, page in PAGES.items()
    }
    functions_lib = ROOT / "netlify" / "functions" / "lib"
    functions_lib.mkdir(parents=True, exist_ok=True)
    (functions_lib / "default-policies.json").write_text(json.dumps(policies, ensure_ascii=False), encoding="utf-8")

    with app.test_request_context("/"):
        for key, page in DASHBOARD_PAGES.items():
            directory = PUBLIC / page["path"].strip("/")
            directory.mkdir(parents=True, exist_ok=True)
            (directory / "index.html").write_text(
                render_template("index.html", site=defaults, article_ai_enabled=False,
                                summary_enabled=False, news_feeds=get_feeds(), analytics_id=analytics_id,
                                dashboard_pages=DASHBOARD_PAGES, current_tab=key, public_origin=ORIGIN),
                encoding="utf-8",
            )

        for slug, document in PAGES.items():
            page_dir = PUBLIC / slug
            page_dir.mkdir(parents=True, exist_ok=True)
            updated = UPDATED
            (page_dir / "index.html").write_text(
                render_template("legal.html", page=slug, document=document, pages=PAGES,
                                updated=updated, contact=defaults["email"], custom_text=None,
                                site=defaults, analytics_id=analytics_id),
                encoding="utf-8",
            )

        admin_dir = PUBLIC / "admin"
        admin_dir.mkdir(parents=True, exist_ok=True)
        (admin_dir / "index.html").write_text(
            render_template("admin.html", site=defaults, login_url="https://telegram-bot-multi-user.onrender.com/owner/news69-login"),
            encoding="utf-8",
        )

        login_dir = PUBLIC / "admin" / "login"
        login_dir.mkdir(parents=True, exist_ok=True)
        (login_dir / "index.html").write_text(render_template("admin_password_login.html", site=defaults, login_csrf="", configured=False), encoding="utf-8")

        poch_dir = PUBLIC / "admin" / "poch"
        poch_dir.mkdir(parents=True, exist_ok=True)
        (poch_dir / "index.html").write_text(render_template("poch_login.html"), encoding="utf-8")

        for action in ("confirm", "unsubscribe", "privacy"):
            email_dir = PUBLIC / "email" / action
            email_dir.mkdir(parents=True, exist_ok=True)
            template = "email/privacy.html" if action == "privacy" else "email/action.html"
            (email_dir / "index.html").write_text(render_template(template, site=defaults, action=action, csrf_token=""), encoding="utf-8")

    shutil.copytree(ROOT / "static", PUBLIC / "static", dirs_exist_ok=True)
    if os.getenv("NEWS69_PREVIEW_MODE") != "true":
        shutil.rmtree(PUBLIC / "static" / "preview", ignore_errors=True)
    app_js = PUBLIC / "static" / "js" / "app.js"
    bootstrap = (ROOT / "static" / "js" / "netlify_bootstrap.js").read_text(encoding="utf-8")
    app_js.write_text(bootstrap + "\n(async () => { await news69NetlifySettings();\n" + app_js.read_text(encoding="utf-8") + "\n})();\n", encoding="utf-8")
    canonical = ORIGIN
    from xml.etree.ElementTree import Element, SubElement, tostring
    root = Element("urlset", xmlns="http://www.sitemaps.org/schemas/sitemap/0.9")
    for path in (*(page["path"] for page in DASHBOARD_PAGES.values()), "/privacy/", "/terms/", "/disclaimer/"):
        SubElement(SubElement(root, "url"), "loc").text = canonical + path
    (PUBLIC / "sitemap.xml").write_bytes(tostring(root, encoding="utf-8", xml_declaration=True))
    shutil.copyfile(ROOT / "ads.txt", PUBLIC / "ads.txt")
    (PUBLIC / "robots.txt").write_text("User-agent: *\nDisallow: /admin\nDisallow: /api/\nDisallow: /email/confirm\nDisallow: /email/unsubscribe\n\nSitemap: " + canonical + "/sitemap.xml\n", encoding="utf-8")
    if (ROOT / "static" / "googleb49f8518abba544b.html").exists():
        shutil.copyfile(ROOT / "static" / "googleb49f8518abba544b.html", PUBLIC / "googleb49f8518abba544b.html")

    (PUBLIC / "_headers").write_text(
        "/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n"
        "  X-Frame-Options: DENY\n  Permissions-Policy: camera=(), microphone=(), geolocation=()\n\n"
        "/\n  Cache-Control: no-cache\n\n"
        "/admin/*\n  Cache-Control: no-store\n\n"
        "/privacy/*\n  Cache-Control: no-cache\n\n"
        "/terms/*\n  Cache-Control: no-cache\n\n"
        "/disclaimer/*\n  Cache-Control: no-cache\n\n"
        "/static/*\n  Cache-Control: public, max-age=31536000, immutable\n\n"
        "/api/*\n  Cache-Control: no-store\n\n"
        "/admin/api/*\n  Cache-Control: no-store\n",
        encoding="utf-8",
    )
    (PUBLIC / "site-config.json").write_text(json.dumps({"settings": defaults}, ensure_ascii=False), encoding="utf-8")
    # Content fingerprints invalidate old browser caches while unchanged assets stay cacheable.
    import hashlib
    import re
    from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
    def fingerprint(match):
        parsed = urlsplit(match.group(2))
        asset = PUBLIC / parsed.path.lstrip("/")
        if not asset.is_file():
            raise FileNotFoundError("Required static asset is missing: " + parsed.path)
        query = dict(parse_qsl(parsed.query))
        query["build"] = hashlib.sha256(asset.read_bytes()).hexdigest()[:12]
        link = urlunsplit(("", "", parsed.path, urlencode(query), parsed.fragment))
        return match.group(1) + link + match.group(3)
    if os.getenv("NEWS69_PREVIEW_MODE") == "true":
        preview_header_path = PUBLIC / "_headers"
        preview_header_path.write_text(preview_header_path.read_text().replace("X-Frame-Options: DENY", "X-Frame-Options: SAMEORIGIN").replace("public, max-age=31536000, immutable", "no-store"), encoding="utf-8")
        with (PUBLIC / "_headers").open("a") as preview_headers:
            preview_headers.write("\n/*\n  X-Robots-Tag: noindex, nofollow\n")
        preview_label = "News69 preview"
        if os.getenv("NEWS69_FUNCTIONS_PREVIEW") == "true":
            preview_label = "News69 Cloudflare function preview"
        else:
            preview_label += ' · <a style="color:#8ff1dc" href="/static/preview/timers.html">Adjust collection timers</a>'
        for preview_html in PUBLIC.rglob("*.html"):
            content = preview_html.read_text(encoding="utf-8")
            content = re.sub(r"(<body[^>]*>)", rf'\1<div style="padding:10px 16px;background:#153a3b;color:#dcfffa;font:13px Arial,sans-serif;text-align:center">{preview_label}</div>', content, count=1)
            preview_html.write_text(content, encoding="utf-8")
    for html in PUBLIC.rglob("*.html"):
        html.write_text(re.sub(r'((?:src|href)=")(/static/[^" ]+)(")', fingerprint, html.read_text(encoding="utf-8")), encoding="utf-8")



if __name__ == "__main__":
    main()


