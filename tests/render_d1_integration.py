"""Exercise the Flask owner session against a local Worker and read D1 independently."""
import json
import os
import re
import sqlite3
from pathlib import Path
from unittest.mock import patch

from flask import Flask
from werkzeug.security import generate_password_hash

from admin import init_admin
from services.admin_settings import SettingsService
from services.http import fetch

root = Path(__file__).resolve().parents[1]
origin = "https://localhost"
app = Flask(__name__, template_folder=str(root / "templates"))
app.config.update(ADMIN_ORIGIN=origin, NEWS69_ADMIN_BRIDGE_SECRET="synthetic-bridge-" * 3,
                  NEWS69_D1_SETTINGS_TOKEN=os.environ["NEWS69_D1_SETTINGS_TOKEN"],
                  NEWS69_ADMIN_PASSWORD_HASH=generate_password_hash("fixture-owner", method="pbkdf2:sha256:600000"))
app.jinja_env.globals["site"] = {"name": "News69"}
init_admin(app)
app.extensions["site_settings"] = SettingsService(app)
client = app.test_client()

def local_worker(url, **kwargs):
    assert url == "https://news69-worker.kommasvjc.workers.dev/admin/api/state"
    return fetch("http://127.0.0.1:8787/admin/api/state", **kwargs)

def call(method, path, **kwargs):
    return client.open(path, method=method, base_url=origin, **kwargs)

def saved():
    for path in Path("cloudflare/.wrangler/state").rglob("*.sqlite"):
        with sqlite3.connect(path) as db:
            if db.execute("SELECT 1 FROM sqlite_master WHERE name='news69_state'").fetchone():
                row = db.execute("SELECT value FROM news69_state WHERE key='admin:state'").fetchone()
                if row:
                    return json.loads(row[0])
    raise AssertionError("D1 settings record missing")

with patch("services.admin_settings.fetch", side_effect=local_worker):
    assert call("GET", "/admin/api/state").status_code == 401
    page = call("GET", "/admin/login")
    token = re.search(rb'data-csrf="([^"]+)"', page.data)[1].decode()
    headers = {"Origin": origin, "X-CSRF-Token": token}
    assert call("POST", "/admin/api/password-session", headers=headers, json={"password":"fixture-owner"}).status_code == 200
    state = call("GET", "/admin/api/state").get_json()
    headers["X-CSRF-Token"] = state["csrf"]
    state["sources"] = []
    intervals = dict(news=300, markets=300, commodities=900, events=10800, weekly=43200, telegram=300)
    state["settings"]["collection_intervals"] = {**intervals, "markets":420}
    assert call("POST", "/admin/api/state", json=state, headers=headers).status_code == 400
    state["settings"]["collection_intervals"] = intervals
    state["settings"]["name"] = "Dashboard test"
    assert call("POST", "/admin/api/state", json=state, headers={"Origin":origin}).status_code == 403
    response = call("POST", "/admin/api/state", json=state, headers=headers)
    assert response.status_code == 200, response.status_code
    record = saved()
    assert record["revision"] == state["revision"] + 1 == response.get_json()["revision"]
    assert record["settings"]["name"] == "Dashboard test"
    assert record["settings"]["collection_intervals"] == intervals
    assert call("POST", "/admin/api/state", json=state, headers=headers).status_code == 409
    assert saved() == record
print("Passed owner login, CSRF, save, D1 readback, and stale-save rejection.")
