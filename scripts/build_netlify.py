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
from feeds import get_feeds
from legal import CONTACT, PAGES, UPDATED

DEFAULT_SETTINGS = {
    "name": "News 69", "contact": "Kumar", "email": "kommasvjc@gmail.com",
    "telegram_url": "https://t.me/pikinava", "theme": "dark", "news_seconds": 300,
    "quotes_seconds": 60, "telegram_seconds": 10, "new_badge_seconds": 5,
    "tab_labels": {"news": "Latest news", "markets": "Markets & indices", "assets": "COMMODITIES",
                    "horizon": "EVENTS", "weekly": "Last Week", "telegram": "Telegram", "contact": "Contact Us"},
    "saved_news": True, "ai_summary": True, "news_alerts_enabled": True, "dashboard_motion_enabled": True, "tab_themes_enabled": True,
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
    defaults = {**DEFAULT_SETTINGS, "tab_labels": {}}
    analytics_id = os.getenv("GOOGLE_ANALYTICS_ID", "G-X67QQ3T58D").strip()
    policies = {
        slug: "\n\n".join([page["title"], page["intro"]] + [heading + "\n" + "\n\n".join(paragraphs) for heading, paragraphs in page["sections"]])
        for slug, page in PAGES.items()
    }
    functions_lib = ROOT / "netlify" / "functions" / "lib"
    functions_lib.mkdir(parents=True, exist_ok=True)
    (functions_lib / "default-policies.json").write_text(json.dumps(policies, ensure_ascii=False), encoding="utf-8")

    with app.test_request_context("/"):
        (PUBLIC / "index.html").parent.mkdir(parents=True, exist_ok=True)
        (PUBLIC / "index.html").write_text(
            render_template("index.html", site=defaults, article_ai_enabled=False,
                            summary_enabled=False, news_feeds=get_feeds(), analytics_id=analytics_id),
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

    shutil.copytree(ROOT / "static", PUBLIC / "static", dirs_exist_ok=True)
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


if __name__ == "__main__":
    main()

