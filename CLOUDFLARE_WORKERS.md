# Cloudflare Workers migration (experimental)

This branch adds an initial Python Workers entry point. It is **not a production-ready deployment** and does not replace the current Render service.

## Why this needs more than a deployment setting

News69 currently starts a Flask app with a conventional Python process and Waitress. It uses thread pools and daemon threads for provider refreshes, process-local TTL caches and scheduler locks, Flask templates/static-file lookup, and a set of third-party integrations. Cloudflare Workers runs request handlers in an isolate with execution and compatibility limits. The supported Flask WSGI adapter is only one part of the migration.

The current app also imports `curl_cffi` for bounded external HTTP and uses yfinance, Trafilatura, timezone data, the Telegram bot bridge, and the admin settings/history bridge. Each runtime dependency and outbound request path must be checked against Python Workers. In particular, the current implementation must not assume that a background thread continues after the HTTP response or that in-memory data is shared or durable.

## Work remaining before a deploy can be considered usable

1. Replace `services/http.py` transport with a Workers-compatible outbound request adapter while retaining timeout, redirect, response-size, and URL safety checks.
2. Move RSS refresh, quote/event refresh, article extraction, and weekly history work into Cloudflare Cron Triggers or explicit request-time work that fits the CPU budget. Persist shared cache/job state in a suitable Cloudflare data product or continue using the existing bot/database bridge where appropriate.
3. Adapt the Flask static route to the Workers Static Assets binding. Ensure templates and legal pages are packaged and rendered correctly.
4. Audit each dependency and remove or replace any native/system dependency unsupported by the Workers runtime.
5. Configure secrets as Worker secrets. Do not commit `.env`, API keys, session secrets, or the admin bridge secret.
6. Run local `pywrangler dev` and verify landing page, static assets, health, news, markets, history, admin login, Telegram feed, scheduled refresh, and legal pages.
7. Deploy a preview on `workers.dev`; review logs and CPU/request limits before changing DNS or disabling Render.

## Local development

Install Node.js and the current Wrangler/Python Workers tooling, then follow Cloudflare's Python Workers Flask guide. The initial adapter is in `cloudflare_worker.py`; configuration is in `wrangler.jsonc`. The project dependency manifest and asset routing still need to be completed as part of the compatibility work.

Cloudflare's Python Workers documentation currently supports Flask via `workers.wsgi` and can serve static assets alongside the Worker. Free-plan limits include a daily request quota and a low CPU budget per invocation; confirm current limits before production use.
