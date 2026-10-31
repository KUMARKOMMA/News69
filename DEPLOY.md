# Deploy News 69

The project requires a Python server. Static-only hosting cannot run the API. No deployment has been created for you; these steps deploy the exact Flask project. Check your chosen provider's current plan and billing before selecting resources.

## Before deploying

1. Run the test suite locally and commit the project to your own Git repository.
2. Do not commit `.env`, FYERS tokens, or Gemini keys. The included `.gitignore` excludes them.
3. Keep one application process initially because the TTL cache and refresh locks are in memory.
4. Leave FYERS and Gemini disabled unless you intend to use their credentials/quotas.

## Render: Python web service

1. Create a **Web Service** from your repository.
2. If your repository contains the outer `market-dashboard` folder, set the service's root directory to `market-dashboard`. If the files are at the repository root, leave root directory blank.
3. Select Python and set:
   - Build command: `pip install -r requirements.txt`
   - Start command: `python serve.py`
   - Health check path: `/api/health`
4. Set environment variables:
   - `HOST=0.0.0.0`
   - `QUOTE_PROVIDER=yfinance`
   - `GEMINI_ENABLED=false`
   - `LOG_LEVEL=INFO`
5. Render supplies `PORT`; do not hardcode it in the command. `serve.py` reads it.
6. Deploy, open the assigned URL, and allow the first API fetches to complete. Inspect `/api/health` and the logs if a provider is unavailable.

The included `render.yaml` is an alternative Blueprint configuration for a repository with the project files at its root. It requests the free plan; availability and limitations are controlled by Render. Change the plan only when you intend to do so. A free host may sleep while idle, which empties the memory cache and makes the next visit a cold load.

Official guide: https://render.com/docs/deploy-flask
Blueprint specification: https://render.com/docs/blueprint-spec

## Railway: repository or Dockerfile

1. Create a project from the Git repository containing this app.
2. Set the root directory appropriately if `market-dashboard` is nested.
3. With the included Dockerfile, Railway can build the Python image and use its `python serve.py` command. For a native Python service, set the install command to `pip install -r requirements.txt` and start command to `python serve.py`.
4. Set `HOST=0.0.0.0`, `QUOTE_PROVIDER=yfinance`, and `GEMINI_ENABLED=false`.
5. Use Railway's injected `PORT`. Set the health-check path to `/api/health`.
6. Generate a domain, deploy and check the page plus `/api/health`.

Official guide: https://docs.railway.com/guides/flask
Start command reference: https://docs.railway.com/deployments/start-command

## Docker locally

Run these commands in the directory containing `Dockerfile`:

```bash
docker build -t market-atlas .
docker run --rm -p 5000:5000 --env-file .env -e HOST=0.0.0.0 -e PORT=5000 market-atlas
```

Copy `.env.example` to `.env` first. The explicit HOST/PORT overrides ensure the host mapping is reachable. The container uses a non-root user and does not contain your `.env` file. Do not expose development debug mode.

## Operating notes

- No browser CORS setup is needed: HTML, assets and APIs share the same origin.
- One Waitress process runs 12 request threads; provider fetches are independently bounded and refreshes coalesce. Increase capacity only after measuring. For multiple instances/workers, implement Redis plus distributed refresh locks first.
- Quotes use a 60-second backend cache and news uses five minutes. Repeated manual clicks do not bypass provider cache limits.
- RSS feeds can reject cloud IPs; a 403 from one publisher does not prevent other sources from working. Review source status and adjust the editable feed catalogue. Do not bypass publisher access controls.
- Update RBI's annual official schedule URL and review the dated fallback calendar when new schedules are issued.
- FYERS token expiry is surfaced as unavailable data. Keep tokens current through the provider's normal authorization flow.
- Gemini is off by default. If enabled on a public deployment, account for per-process/restart generation and apply shared budgets/storage or access control.
- The app has no user accounts or private portfolio storage. For a private deployment, configure access control in your hosting/reverse-proxy layer.
- `requirements-lock.txt` records the verified environment. The Dockerfile and default guide use bounded direct dependencies from `requirements.txt`; use the lock file instead if you need the exact verified versions, and re-test upgrades.

## Rollback

Use the host's previous successful deployment or redeploy the previous Git commit. Restore configuration independently when necessary. Restarting loses only transient cache data; there is no application database to migrate.

### Existing Telegram owner integration

The owner control room at `/admin` uses the existing @Pikinavbot owner login and database.
Set matching `NEWS69_ADMIN_BRIDGE_SECRET` values on both web services (minimum 32 random
characters), plus `ADMIN_ORIGIN=https://news69.onrender.com` on the dashboard. These are
service environment variables, not repository files. Preserve all existing database,
webhook and bot credentials. Deploy the bot bridge and dashboard code together. No new
paid infrastructure or separate database is required.
