# News 69 — Global Market News Dashboard

A complete single-page Flask dashboard with vanilla HTML/CSS/JavaScript. No frontend framework, build step, paid API key, or database is needed for the default setup. All seven implementation phases are included. FYERS and Gemini are optional and disabled by default.

## Quick start: Windows PowerShell

Extract the ZIP and open PowerShell in the extracted `market-dashboard` folder. Install Python 3.11 or newer first if necessary (`py -3 --version`).

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
Copy-Item .env.example .env
.\.venv\Scripts\python.exe app.py
```

Open **http://127.0.0.1:5000**. Stop with **Ctrl+C**. Copy `.env.example` only on first setup; do not overwrite existing credentials when upgrading. Using the virtual environment's Python directly avoids PowerShell execution-policy changes.

## Quick start: macOS / Linux

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
cp -n .env.example .env
.venv/bin/python app.py
```

The first load fetches provider data and can take several seconds. Each panel loads independently. If port 5000 is busy, change `PORT` in `.env` and restart. This is a server application: opening `templates/index.html` directly will not work.

For production serving locally, use `python serve.py` with the same virtual environment. It uses Waitress, not Flask's development server. Deployment instructions are in **DEPLOY.md**.

## Included features

- Ten indices: S&P 500, Nasdaq, Dow, PHLX Semiconductor (SOX), Nikkei 225, Hang Seng, FTSE 100, DAX, Sensex, Nifty 50.
- WTI and Brent futures (USD/barrel), gold futures (USD/troy ounce), Bitcoin (USD), Dollar Index (points).
- Price and change versus the previous close, directional symbols and red/green colours, provider observation timestamps and local session-close times where supplied.
- RSS headlines, short plain-text excerpts, publisher links, region chips, multi-word search, seven-story pages with Previous/Next navigation, and source status. Publisher, region, search, weekly headline and seven-day history views use the same page size; changing filters returns to page one.
- Upcoming Fed, ECB, BoJ and RBI decision dates; major US company earnings estimates. Central-bank and earnings filters and additional-event pagination.
- Responsive desktop/mobile layout, system/light/dark theme, keyboard search shortcut `/`, focus styles, reduced-motion support, loading skeletons, empty/error/offline states.
- Quotes refresh every 60 seconds, news every five minutes, calendar every hour while the page is visible. Returning to the page catches up due updates. Background tabs pause requests.
- Manual refresh retrieves the current backend snapshot; it respects backend TTLs to avoid repeated provider calls across visitors. Cached errors retry after at most 30 seconds on the next request.
- Optional read-only FYERS Indian indices including Bank Nifty; optional Gemini daily market digest.

**Data semantics:** fetching every minute does not guarantee exchange-real-time data. Yahoo quotes may be delayed. Each quote shows the observation time separately from the dashboard's last-fetch timestamp. Indices are **points**, including Sensex/Nifty; Indian values use `en-IN` grouping and Asia/Kolkata time, without incorrectly treating an index level as a rupee asset price. Cross-asset prices retain their source currency. No FX conversion is performed. BTC's change is versus the previous daily UTC close, not a rolling 24-hour return.

## Project layout

```text
market-dashboard/
├── app.py                         # App factory and web/API blueprints
├── config.py                      # Validated .env configuration
├── feeds.py                       # Editable eight-source RSS catalogue
├── providers/
│   ├── base.py                    # Provider protocol and instrument metadata
│   ├── yfinance_provider.py       # Yahoo quotes and earnings
│   └── fyers_provider.py          # Optional read-only FYERS adapter
├── services/
│   ├── cache.py                   # TTL cache and Redis-ready interface
│   ├── common.py                  # Refresh coalescing and metadata envelopes
│   ├── http.py                    # Total HTTP timeout, bounded body, safe logs
│   ├── news.py                    # RSS, tagging, deduplication and filtering
│   ├── quotes.py                  # Parallel fetches and per-symbol fallback
│   ├── events.py                  # Calendar parsers, snapshots and earnings
│   └── summary.py                 # Optional cached Gemini digest
├── data/calendar_snapshot.json    # Dated official-source fallback schedules
├── templates/index.html
├── static/css/app.css
├── static/js/app.js
├── static/favicon.svg
├── tests/
├── scripts/check_sources.py       # Optional live diagnostic
├── serve.py                       # Cross-platform Waitress server
├── requirements.txt
├── requirements-lock.txt          # Exact versions used for verification
├── .env.example
├── .gitignore
├── Dockerfile
├── .dockerignore
├── render.yaml
├── DEPLOY.md
├── VERIFICATION.md
└── README.md
```

Package `__init__.py` files are also included. The ZIP excludes real `.env` files, credentials, virtual environments, runtime caches, browser QA fixtures and downloaded news content.

## Environment configuration

Copy `.env.example` to `.env`. Settings load beside `config.py`; existing host environment variables take precedence. Restart after changes. Invalid configuration fails at startup with a specific message. No credentials appear in client JavaScript or API responses.

| Variable | Default | Purpose |
| --- | --- | --- |
| HOST | 127.0.0.1 | Bind address; use 0.0.0.0 on a host/container |
| PORT | 5000 | HTTP port; host-provided PORT takes precedence |
| LOG_LEVEL | INFO | DEBUG, INFO, WARNING, ERROR, CRITICAL |
| CACHE_BACKEND | memory | Redis-ready interface; only memory implemented |
| CACHE_MAX_ENTRIES | 256 | Bounded count of aggregate cache entries |
| NEWS_CACHE_TTL | 300 | RSS cache lifetime in seconds |
| QUOTES_CACHE_TTL | 60 | Quote cache lifetime in seconds |
| EVENTS_CACHE_TTL | 3600 | Calendar/earnings cache lifetime in seconds |
| EXTERNAL_TIMEOUT_SECONDS | 8 | Total timeout per HTTP request, maximum 8 |
| QUOTE_PROVIDER | yfinance | `fyers` enables hybrid Indian quotes |
| FYERS_CLIENT_ID | empty | Optional FYERS application ID |
| FYERS_ACCESS_TOKEN | empty | Optional FYERS token; keep current |
| REUTERS_RSS_URL | empty | Optional direct Reuters RSS override; otherwise labelled Google News delivery |
| EARNINGS_SYMBOLS | AAPL,MSFT,NVDA,AMZN,GOOGL,META,TSLA | Up to 20 US earnings tickers; empty disables |
| GEMINI_ENABLED | false | Explicit opt-in for daily AI digest |
| GEMINI_API_KEY | empty | Required only when Gemini is enabled |
| GEMINI_MODEL | gemini-3.5-flash | Configurable supported Gemini model ID |

FYERS mode requires both FYERS credentials. Gemini mode requires its key. Neither is called with the default settings.

## APIs

| Endpoint | Behaviour |
| --- | --- |
| `GET /api/quotes` | `quotes` array containing indices and assets, aggregate status, sources, update time and cache metadata |
| `GET /api/news?region=India&q=nifty&limit=20` | Filtered `items`, total matches, limit, source status and freshness |
| `GET /api/events` | Upcoming `events`, per-source status and freshness |
| `GET /api/health` | Provider state and cache age without fetching external data or exposing secrets |
| `GET /api/weekly` | Previous completed week: selected headlines and actual closing-price changes |
| `GET /api/summary` | Disabled by default; daily digest when explicitly enabled |

News regions: `All`, `US`, `Europe`, `Asia`, `India`, `Macro` (case-insensitive). Search requires every word to occur in the headline or summary. `q` is at most 120 characters; `limit` is 1–200 (default 60). Filtering reuses one aggregate news cache, avoiding cache entries for arbitrary searches.

Successful or partial data returns HTTP 200; total unavailability returns HTTP 503 with a structured payload. Invalid filters return JSON 400. Unknown routes return JSON 404. Unexpected exceptions are logged and return a generic JSON 500. `/api/health` remains HTTP 200 for a running app, while its `status` reports degradation; hosting health checks therefore do not restart an otherwise healthy app for upstream outages. Before initial fetch, providers report `not_initialized`.

`updated_at` means the last fetch with usable data. `last_attempt_at` is the last attempted refresh. Individual quotes also contain `observed_at` and `fetched_at`. Cache metadata describes the response envelope's lifetime; it does not replace data timestamps. No browser-side HTTP caching obscures these values.

## News sources and failure handling

The editable `get_feeds()` list in `feeds.py` has all eight requested publishers. Add or remove a `Feed` entry there. Feeds must be RSS/Atom over HTTP(S), not article pages.

- **Reuters Business:** publisher-checked headlines via Google News RSS by default, explicitly labelled “Reuters Business (via Google News)”. Set `REUTERS_RSS_URL` to use your authorized direct RSS feed instead. This is aggregator delivery, not an official free Reuters newswire.
- **CNBC Markets:** verified CNBC markets RSS endpoint on `search.cnbc.com`.
- **Economic Times, Livemint, Nikkei Asia and Investing.com:** their RSS endpoints are configured.
- **Yahoo Finance:** a working Yahoo ticker-headline RSS endpoint covering the default large-cap US tickers. It is a curated ticker feed, not an exhaustive world-news wire. Syndicated stories link to the URL supplied by Yahoo.
- **Moneycontrol:** tries its direct RSS first. On failure, it uses publisher-checked Google News RSS, labelled “Moneycontrol (via Google News)”. If both fail, the existing stale-data/unavailable handling applies.

Google News items must identify the expected publisher domain in their RSS source metadata. This is an attribution check, not cryptographic verification. Aggregator links go through Google News to the original article. Aggregator descriptions often repeat headlines. Such cards now request a source-grounded article summary on demand; they show an explicit unavailable message if no accessible content can be summarized. Coverage and timing can differ from a publisher feed.

Feeds fetch concurrently with bounded response sizes. Each feed contributes up to 60 items; the aggregate is capped at 400. Items older than seven days or implausibly far in the future are ignored. Unknown publication times are labelled and sorted last, never replaced with a fabricated publication time. HTML is removed, entities decoded, and summaries limited to 35 words/220 characters. The RSS aggregation path does not fetch article bodies. Missing summaries can fetch permitted public article pages separately, on demand; only short summaries are returned and cached. Similar headlines are deduplicated; meaningful numerical differences are preserved. Tags are deterministic keyword heuristics with a source-region fallback and can misclassify ambiguous stories.

If a previously working feed fails, its retained headlines can remain for up to 24 hours with a cached label; other feeds continue updating. The browser inserts all external content through text nodes/`textContent`, and links allow only HTTP(S). A Content Security Policy additionally blocks inline scripts.

## Calendar provenance and maintenance

Fed, ECB, BoJ and RBI schedules are fetched from official pages and parsed into decision days. Multi-day meetings use the final day, not the meeting's start. The date is displayed in the event's own timezone; exact announcement times are deliberately marked **TBA** when not represented in the schedule parser. No release time is invented. Earnings dates come from yfinance and are always labelled estimates, with company/Yahoo links.

If an official source is unavailable or its page structure changes, the service first uses recent cached events, then the dated schedule in `data/calendar_snapshot.json`. Saved entries are visibly labelled with their verification date. Past entries are removed even during the hourly cache lifetime; expired schedules are never rolled forward into invented future dates.

The included fallback was checked against official pages on **27 October 2026**. RBI initially timed out but succeeded during the final live test; its snapshot now also uses the official source. RBI publishes annual schedule URLs, so update the RBI URL in `BANKS` in `services/events.py` when the new annual notice is published. The other parsers discover years from their source pages. Keep snapshots current by reviewing dates against official announcements. Empty or changed sources are reported rather than treated as verified schedules.

## Cache design / Redis migration

`CacheBackend` defines `get`, `set`, `delete`, `clear`, and `inspect`. Values are JSON-serializable copies; top-level `None` is reserved for cache misses. Expiry uses a monotonic clock. Thread locks protect operations, and a per-service refresh lock coalesces concurrent cold-cache requests. Expired data is returned only through explicit stale access. Eviction prefers expired entries, then least-recently-used entries.

The memory cache is per process and resets on restart. Use a **single application process** until adding shared storage; Waitress provides concurrent threads within that process. Quote fallback is limited to six hours since the last successful fetch; stale news to 24 hours; runtime calendar fallback to seven days, followed by labelled static schedules.

For Redis, implement the same protocol, preserve payload/update/expiry metadata, retain an envelope for explicit stale fallback, and use shared timestamps rather than storing process-monotonic values. Add distributed refresh locks for multiple workers, select the adapter in `create_app`, and keep `REDIS_URL` in the environment. Redis is not claimed to be implemented: `CACHE_BACKEND=redis` currently fails clearly.

## Optional FYERS

1. Create/authorize your FYERS API app through FYERS and obtain its Market Data permission and current token.
2. Set `QUOTE_PROVIDER=fyers`, `FYERS_CLIENT_ID`, and `FYERS_ACCESS_TOKEN` in `.env`.
3. Restart. Nifty 50, Sensex and the extra Bank Nifty tile use FYERS. The other markets continue using yfinance.
4. On token or symbol-access errors, the affected tiles show unavailable/cached data; they do not silently switch providers. Renew credentials through FYERS when needed.

This adapter only reads `/data/quotes`; it never places orders. Account entitlement and valid credentials are required. Live account authentication was not tested because no credentials were supplied; response parsing and authorization-header construction are covered by mocked tests.

Official reference: https://fyers.in/api-docs/v3/api/market-data/quotes/

## Optional Gemini daily summary

Set `GEMINI_ENABLED=true`, add `GEMINI_API_KEY`, and choose a supported `GEMINI_MODEL`. Restart to reveal the digest card. The service sends up to 24 recent, non-cached headline records (title, publisher, region and publication time), not full articles or account data. The system prompt treats feed text as untrusted data and asks for a neutral short digest using only those headlines.

The successful digest is cached until the next midnight in Asia/Kolkata; failures retry no sooner than five minutes. With in-memory caching, a restart or another process can generate another digest that day. Provider charges/quotas may apply when you enable this option. No Gemini requests were made during this build; a mocked API verifies parsing and daily caching. For multi-instance hosting, add shared storage/budget controls before enabling it broadly.

Official reference: https://ai.google.dev/api/generate-content

## Tests and diagnostics

```powershell
# Windows
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
.\.venv\Scripts\python.exe scripts\check_sources.py
```

```bash
# macOS / Linux
.venv/bin/python -m unittest discover -s tests -v
.venv/bin/python scripts/check_sources.py
```

The unit suite is offline and uses controlled provider responses. The optional source check makes real, bounded network requests and prints counts/statuses. It does not enable Gemini. See **VERIFICATION.md** for tested versions, observed live-source availability and browser QA scope.

## Phase completion

1. Flask foundation, config, TTL cache and instructions.
2. Pluggable quote providers and `/api/quotes`.
3. RSS pipeline, region tagging, search and `/api/news`.
4. Live-source calendar/earnings service and `/api/events`.
5. Responsive vanilla frontend, tiles, feeds, filters and themes.
6. Auto-refresh, loading states, error/stale/offline handling and polish.
7. Optional FYERS, Gemini daily digest, production entry point and Render/Railway deployment guide.

No production deployment or account creation has been performed. The default application is ready to run locally.

## K69 dashboard update

The dashboard is now News 69, with red/gold armour styling and cyan status accents. Latest news, Markets & indices, and Contact Us are separate accessible tabs. Markets include session ranges from the available intraday chart bars, not 52-week ranges. USD/INR is INR per USD and uses Indian number/currency formatting.

The calendar includes Indian financial-results board notices from NSE, filtered to notices whose purpose explicitly names financial results. Use Earnings region → India to see them. These are scheduled board meetings; exact publication times are not guaranteed. Provider failures retain recent notices and expose source status. US earnings estimates remain available.

Contact: kumar — kommasvjc@gmail.com. The Latest news section has its own refresh button; refresh respects the shared news TTL. The browser news timeout is now 90 seconds to accommodate slower cloud refreshes; every individual upstream HTTP call still has an eight-second timeout.

## Two-line briefs, independent sections and Last Week

News cards display up to three lines of a source-grounded brief, capped at 35 words / 220 characters. Short excerpts are never padded to fill the space. Distinct publisher excerpts are used when supplied. A headline-only card requests a summary from available article content; repeated headlines are never displayed as summaries. No per-headline AI API charges are introduced.

Across asset classes and On the horizon now have independent tabs, alongside News, Markets, Last Week and Contact Us. A live top-right clock shows date/time in Asia/Kolkata with seconds. It is distinct from quote observation and last-fetch timestamps.

`GET /api/weekly` loads the previous completed Monday–Sunday week. Week selection and headline publication boundaries use Asia/Kolkata. Historical performance uses Yahoo daily closes for all 16 default instruments, even when live Indian quotes use FYERS: the last available close before that Monday is compared with the last available close inside that week, using each market's local calendar. Both actual dates and closing prices are exposed. Missing baselines or weekly closes produce unavailable data, never a fabricated return. Unadjusted continuous futures can include contract-roll effects; a rise in USD/INR means more rupees per dollar.

The weekly report fetches region-specific Google News RSS searches for the date range, filters source metadata to the existing publisher allowlist, deduplicates stories and selects up to four per region using explicit market-keyword ranking. This is a selected sample, not a complete archive or editorial guarantee of importance. Regional query failures are listed independently. Measured market moves provide context alongside headlines, not proof of causation.

Weekly data loads only when its tab is opened and is cached for one hour. Returning on a new week invalidates the prior week's cached report. The UI refreshes an already-loaded report hourly; each external call remains bounded to eight seconds. A same-period historical quote/headline fallback is limited to 24 hours and labelled cached. The service has no persistent news archive or paid news subscription.

## Actual article summaries

Cards with a genuine publisher excerpt show it immediately. Missing excerpts are handled by `services/articles.py`: it checks a public article description first, then uses Trafilatura to extract accessible article text and selects up to two relevant source sentences. The result is an **extractive summary**, not an LLM paraphrase. It keeps the original facts and numbers, limits output to 35 words / 220 characters, and links to the source. This works without Gemini or other AI keys.

`GET /api/news/<article_id>/summary` accepts only an ID already in the current news or weekly cache. It never accepts an arbitrary caller-supplied URL. Statuses are `ok` (200), `pending` (202), `busy` (429), or `unavailable` (200); unknown IDs return 404. Article summaries do not delay `/api/news` or `/api/weekly`.

The browser requests summaries only as cards approach the viewport, with at most three active requests. The shared backend has three workers and a bounded 32-job queue. Concurrent requests for the same article coalesce. Publisher update times and excerpt changes invalidate both browser and backend brief caches. If optional enrichment fails, an existing publisher excerpt remains visible. Short successful results are cached for 24 hours; unsuccessful results for five minutes. The separate 512-entry cache stores no full article text/HTML and does not evict the main quote/news cache. Cache data is per process and resets on restart.

Supported hosts include Axios, BBC, the Guardian and the Federal Reserve as well as the original market publishers. Custom RSS sources with other article hosts still require an explicit allowlist addition. Fetching is limited to supported publisher hosts, with public-DNS checks, port restrictions, manual redirect validation, bounded response bodies and eight-second HTTP timeouts. Publisher robots policies are checked and cached. Paywalls, access-denied responses, browser challenges and unsupported/opaque aggregator links are not bypassed. Google News destinations are used only when exposed through an ordinary public URL, redirect or page link; no internal decoding RPCs are called. Some Google News links and publishers therefore remain unsummarizable. A public teaser/description can be used without accessing restricted article text.

If article content cannot be accessed, does not match the headline, or does not produce a distinct summary, the card says **“Summary unavailable. Read the original article for details.”** It does not repeat the title or manufacture details. Article metadata and extracted summaries are labelled separately in the UI. Extraction quality can vary, so the source link remains the reference.

### Free-tier AI summaries and Telegram

Contact Us includes [@pikinava](https://t.me/pikinava). This is a link only; the app does not send Telegram messages.

For optional AI rewrites of the three-line news briefs, create a key at https://aistudio.google.com/apikey using a project on the **free tier with billing disabled**. In Render → Environment, set `GEMINI_API_KEY` to that secret, `ARTICLE_AI_ENABLED=true`, `ARTICLE_AI_MODEL=gemini-2.5-flash-lite`, and `ARTICLE_AI_DAILY_LIMIT=10`, then redeploy. Never put the key in browser code or Git. `GEMINI_ENABLED` controls the separate daily digest and can stay false.

Only a headline and short source excerpt are sent to Google. AI text is labelled and may contain errors. Missing article content is never invented. Provider quotas vary; errors and exhausted local budgets fall back to source excerpts. Results are cached for 24 hours. The local budget is per process, resets at UTC midnight or process restart, and is not a billing guarantee: keep the Google project unbilled to avoid charges. No paid fallback is configured. Without a key the existing no-cost extractive summaries still work. Free-tier terms: https://ai.google.dev/gemini-api/docs/pricing.

### Telegram channel

The Telegram tab reads `GET /api/telegram`, backed by the existing @Pikinavbot service's fixed `/public/news69-channel` feed. Only incoming posts and edits from the public channel `@news69k` are stored in the bot's existing database. It retains the latest 50 posts; News 69 caches them for 60 seconds and refreshes while the tab is visible. Text and captions render as plain text; media opens on Telegram. No bot credentials are exposed to the dashboard.

Enable `NEWS69_CHANNEL_ENABLED=true` on the bot's Render service and add @Pikinavbot to @news69k as a channel administrator with the minimum permissions Telegram permits. Publish a new channel post to start the feed. Old history is not fetched by the Bot API, and channel deletions are not automatically delivered. Protected posts, private chats and other channels are excluded. Telegram delivery may wait while the free bot service wakes up. This integration never sends messages.

Owner controls: in /admin_dashboard → News 69 posts, posts automatically expire 30 minutes after Telegram posting; owner controls can cancel or restart a timer. Pause incoming posts stops saving new Telegram updates for all visitors until resumed; it keeps existing posts and expiry timers. Settings persist in the bot database.

### Additional sources and faster news loading

Latest News includes Axios, The Guardian Business, BBC Business and Federal Reserve
announcements alongside the existing sources. They use public RSS endpoints without
API keys; publisher attribution and original links remain on cards. Public availability
does not grant unrestricted reuse rights; follow each publisher's applicable terms.
Only short briefs are displayed, never full feed articles.

Duplicate groups are prepared during background feed refreshes, so source/region/search
requests do not repeat similarity comparisons. Returning browsers optionally retain the
last 200 combined headlines for up to 24 hours, labelled as saved while fresh news loads.
Browser storage failures do not prevent the dashboard from loading. Feed updates still
use the backend five-minute TTL and progressive loading. Render's free web service may
sleep after inactivity; an idle-service wake-up is outside application cache control.

Manual **Refresh news** (and the header Refresh button) sends `refresh=1` to bypass the five-minute news TTL. A single background refresh checks feeds, existing cards remain visible, and the button indicates progress until completion. Source filters and automatic polling reuse the cache. Publishers may update their RSS later than their website; a fresh check cannot force a publisher to publish a story.

## Owner control room

Open `/admin` on News69. Sign in using the existing Telegram owner:

1. In your private chat with **@Pikinavbot**, send `/admin_dashboard` and open its single-use owner link.
2. In that owner dashboard, select **News69 control room**. Alternatively return to `/admin` and choose **Continue with Telegram owner login** while the bot owner session is active.
3. The bot issues a one-use, 60-second handoff ticket. News69 exchanges it server-to-server, then creates a secure, HTTP-only, same-site owner session lasting 30 minutes. Signing out or restarting News69 invalidates that session.

The control room supports source create/edit/remove, source and sub-tab toggles, public-feed tests, refresh timers, branding/contact settings, AI-summary and saved-headline switches, plain-text policy publication, Telegram moderation/review/post deletion/timers, service status and configuration history. Settings are stored in the bot service's existing database and sync to the public dashboard within about 30 seconds. Source changes wait for an in-progress feed refresh to finish. Reload the public page to see new tabs and site settings. Changing the default theme does not override a visitor's saved choice.

**Backups:** Activity & status → Download settings backup exports sources, settings and policy text. Restore validates the complete document and revision before saving. The file excludes API keys, login credentials, private bot data and Telegram moderation settings. The latter remain separately persisted by the existing bot service. Keep a current backup before replacing settings.

**Deployment configuration:** Set the same random `NEWS69_ADMIN_BRIDGE_SECRET` (at least 32 characters) on the News69 web service and the existing Telegram bot web service. Keep it in environment variables only. Set `ADMIN_ORIGIN` to your canonical News69 HTTPS origin. The existing bot owner ID, webhook and database configuration remain required. The bridge is narrowly scoped to News69 configuration and moderation; no private bot profiles, portfolios or credentials are exposed. Do not expose the bridge secret in frontend code or backups. Changing it invalidates existing News69 sessions.

Owner-added feeds must be public HTTPS RSS/Atom endpoints without credentials. URL checks reject private/reserved addresses, and actual custom-feed requests pin a validated public address, verify TLS, revalidate redirects, bound response sizes to 3 MB and use an eight-second request budget. Built-in feeds remain trusted defaults. Adding a URL does not grant redistribution rights; follow publisher terms and display short excerpts with attribution. Concurrent saves use revision checks to avoid silently overwriting another session.

## Seven-day News History

Inside **Latest News**, select **News History** beside the publisher sub-tabs. Filter by
publication date in Asia/Kolkata, publisher, region or keywords. When a feed supplies no
publication timestamp, collection time is used for date filtering. Pagination uses a
collection snapshot so later imports do not shift already requested pages.

Successfully fetched feed headlines and short publisher briefs are queued independently
of live-news rendering and saved to the bot's existing PostgreSQL/SQLite database. Repeated
imports of the same publisher/article URL do not create new records or reset the original
collection time. Each publisher keeps its own copy. Summaries are limited to 220 characters;
full articles and Telegram posts are not archived here. Records older than seven days by
publication time (or collection time when missing) are excluded on every query, removed
on ingestion/search, and periodically cleaned hourly while the bot service runs. Provider
backups can retain data longer.

Collection begins at deployment; available recent feed entries can populate earlier days,
but this is not a complete historical backfill. The retry queue is bounded at 6,000 records
and lives in memory; uncommitted entries can be lost on restart or extended outages. Saved
records survive restarts. No paid service or new credential is required: the existing scoped
admin bridge carries archive writes and queries. Visitor requests cannot write the archive.



### Visitor analytics
Set `GOOGLE_ANALYTICS_ID` to your GA4 `G-…` Measurement ID in Render's service environment, then deploy. Leave it blank to disable tracking. Public dashboard and policy pages load Analytics only after visitors choose **Allow analytics**. **Analytics preferences** lets them reject later. Owner administration and APIs have no tracking integration; advertising signals and ad personalization are disabled. Search query strings and URL fragments are excluded from the explicitly configured page location and referrer. The integration counts page loads, not news refresh polls or each dashboard tab switch. The seven-story pagination remains unchanged.

Open Google Analytics → Reports → Realtime, allow analytics on your site in a normal browser without an analytics blocker, and confirm your visit. Standard reports can take 24–48 hours. Counts cover measured visits after installation, not historical traffic or people who decline/block analytics. GA users are an estimate, not a count of identified people. To remove tracking, clear the environment value and redeploy.

### Scheduled market data refresh without visitors

Use the same authenticated scheduler secret already configured for the news job. Each trigger only queues a background refresh; the website reads the cached result. Markets & indices and Across asset classes share one quotes refresh. Events has its own slower refresh.

Add two **POST** jobs in cron-job.org. Use an empty body and the header `Authorization: Bearer <NEWS_REFRESH_SECRET>` for both. Set each job's timezone to **Asia/Kolkata**:

| Data | URL | Schedule |
|---|---|---|
| Indices, USD/INR and commodities | `https://news69.onrender.com/api/tasks/refresh-quotes` | Every minute (`* * * * *`) |
| Events calendar | `https://news69.onrender.com/api/tasks/refresh-events` | Every 6 hours (`0 */6 * * *`) |

Enable failure notifications and keep response-body storage off. A `202` means the job was accepted or is already running. A successful completion appears at `GET /api/tasks/refresh-market-data/status` using the same Authorization header. Dashboard tabs show the next scheduled time in IST, wait 30 seconds after the cron boundary, and reload the saved result; open tabs also notice a new saved-data version automatically. A failed refresh keeps the previous cached data where available.

### Scheduled news refresh without visitors

The deployed single-process Waitress app supports a scheduler such as cron-job.org. Set `NEWS_REFRESH_SECRET` to a dedicated cryptographically random URL-safe token (32–128 characters) in Render's service environment. Keep it separate from the owner bridge secret. Leave it blank to disable the scheduler API. The existing archive bridge must also be configured. Neither token belongs in source control, URLs, screenshots, or scheduler response logs.

Configure one job:

- URL: `https://news69.onrender.com/api/tasks/refresh-news`
- Method: **POST**, empty request body
- Header: `Authorization: Bearer <value of NEWS_REFRESH_SECRET from Render>`
- Schedule: every **5 minutes** (UTC cron: `*/5 * * * *`). Set the scheduler timezone to **Asia/Kolkata** if available; a five-minute interval remains aligned because IST's offset is divisible by five minutes.
- Enable failure/recovery email notifications; keep response-body storage off.

A `202` response means a background job was accepted or is already running, not that database delivery succeeded. `200` with `reason: cooldown` skips a repeat trigger inside four minutes. Visitor requests and the website's Refresh button only read saved headlines; they never fetch publisher feeds. Open dashboards check the saved-news version and update when the scheduled job writes a new snapshot. A failed job permits retry after one minute. No authentication returns `401`; missing scheduler/archive configuration returns `503`. GET on the trigger does not execute anything.

Use **GET** `https://news69.onrender.com/api/tasks/refresh-news/status` with the same Authorization header to check completion. `status: completed` plus `archive_delivery: confirmed` means RSS fetching finished, all queued archive batches were acknowledged, and the database answered a verification query. `successful_sources`, `unavailable_sources`, `headline_count`, and `archive_total` report collection health and counts; they are not a count of newly inserted stories. A partially failing feed set can complete with `feed_status: degraded`. Failures report a safe error code without credentials. cron-job.org's HTTP success notification cannot detect a background failure; inspect status for that distinction.

The job reads saved source settings, uses the same HTML stripping/region rules/deduplication, refreshes the web process cache, and saves through the existing seven-day history pipeline. It never sends Telegram messages. Each external feed/database request retains its existing eight-second timeout. The worker waits at most 60 seconds for an existing RSS refresh and 90 seconds for archive delivery. Browser/manual refresh and scheduler fetching share the news lock. Never configure the scheduler to poll the homepage: it does not run browser JavaScript.

Job status, rate limits and locks are process-local and reset on restart; pending work can be interrupted by a restart/deploy/suspension. The next scheduled call retries collection and database inserts deduplicate. Already committed history survives in the database. For multiple web processes/instances, replace the lock and job record with a shared database/Redis lease and durable queue before scaling. Source settings must be available before the scheduler fetches; a settings-store outage fails the run rather than importing from possibly stale defaults.

Render Free can sleep; the initial wake-up may exceed the external scheduler's timeout. Do not confuse a timeout with a completed job. Use retries/the next scheduled run and inspect authenticated status. A scheduler is not an always-on guarantee. Frequent requests and archive access can keep both News69 and its bot bridge active and use the workspace's shared free instance hours and bandwidth. Review Render usage before enabling 24-hour schedules; an active-hours schedule is an option.


### Publisher tabs by latest story update
Latest News pins **All sources** first and sorts publisher tabs by their newest available publisher publication/update timestamp. The API's `source_latest` mapping is calculated before source, region, keyword, deduplication and response-limit filters. A feed check alone never changes recency; undated sources follow dated ones, and tied/undated sources retain catalogue order. Missing dates are labelled rather than invented. Publisher update dates beyond the ten-minute future tolerance are ignored. The selected publisher, keyboard focus, horizontal scroll position and seven-story page size are preserved when tabs move. Source directory rows follow the same order. History remains in the region row. RSS URLs and the feed-reliability findings are unchanged by this update.

### Telegram lifetime and ten-post pages

In `/admin` → **Telegram & rules**, **Save default timer** sets the lifetime for
new imported posts, measured from the original Telegram posting time. The range
is 1–10080 whole minutes (7 days); existing deadlines are unchanged. Each published
post has **Set timer** (minutes from saving) and **Cancel auto-delete**. Expired or
deleted posts cannot be restored by changing the timer. These actions affect only
website copies, never Telegram messages. The default is stored in the bot database
under `news69:telegram:retention:v1`. Without a saved value it remains 30 minutes.
The public Telegram feed and both admin post lists show 10 posts per page; the feed
still retains at most 50 published posts. Expiry/removal clamps pagination safely.

Telegram refreshes allow one upstream request per website process. Concurrent
requests return a short refreshing response with unverified posts hidden, rather
than waiting in WSGI threads. Sequential manual refresh still bypasses cache.
Quotes/events are loaded when their tabs are opened rather than on the news-only
landing page. The bot handles channel ingestion outside the slow-command lock,
while retaining serial command execution and offloading receipt database calls.

### Direct website admin password

Open `/admin/login` or use **Admin login** in the public footer. This website-only
password grants the existing owner dashboard session for 30 minutes. Existing
Telegram ticket login remains available and no bot configuration is changed.

Set `NEWS69_ADMIN_PASSWORD_HASH` on the News69 Render web service to a Werkzeug
password hash. Generate one locally without putting the password in shell history:

```bash
python -c "from getpass import getpass; from werkzeug.security import generate_password_hash; print(generate_password_hash(getpass('New website password: '), method='pbkdf2:sha256:600000'))"
```

Copy the resulting hash into the environment setting and deploy. Keep the password
in your password manager. Changing or clearing the hash invalidates password
sessions; clearing it disables direct password login. Bot credentials and bot
login sessions are independent. The login is same-origin with CSRF protection and
allows at most five password attempts per minute and twenty per fifteen minutes
per web process. After an application restart, sign in again.

### Bandwidth controls

Successful archive uploads are fingerprinted in a bounded process-local cache.
Unchanged records are skipped for 24 hours; new or edited records are queued
immediately. Failures remain queued and an edit arriving during an upload is sent
afterward. A restart clears the fingerprints, so the first import may resend
existing records safely. Daily resubmission preserves archive retention.

Public news, quotes, events, weekly and Telegram responses support weak ETags.
The client retains at most 24 exact-URL responses and sends If-None-Match on later
reads. A 304 updates check/version metadata without transferring the unchanged
feed. Changed/expired/deleted Telegram posts still return a new list, and failed
verification hides posts. Paged Telegram reloads reuse the shared TTL snapshot; they do not force a bot read for each visitor. The legacy unpaged refresh endpoint remains compatible.

Public text/JSON responses over 1 KB are gzip-compressed when accepted and
smaller after compression. Versioned CSS/JS is cached for a year; bump its query
version when editing it. Other static files cache for one hour. Admin/login and
authenticated task responses retain no-store and are excluded from compression.

News remains scheduled every five minutes; quotes every minute and events every
six hours. The website still restores available browser previews. Weekly and
Telegram, markets and events network reads start when their tabs open. No bot settings are changed.

Telegram browsers use `/api/telegram/version` for small update checks, then
`/api/telegram?page=N` for at most ten posts when changed or navigating. Edits,
deletions, expiry and channel changes affect the version. Verification failures
still hide unverified posts. Version checks share the existing upstream TTL and
lock, so more visitors do not each cause a bot fetch. The bot-to-website
verification itself still reads the existing public feed (up to 50 records);
this release does not introduce a new bot bridge protocol or CDN.
Delayed news/provider retries stop when their panel is inactive or the browser
is hidden. Returning to Telegram checks its version immediately. Owner settings
show the active protections; the existing polling intervals remain editable.

### RSS headline photos and owner switch

Latest News cards use HTTPS image URLs already present in RSS media thumbnails,
image enclosures, media content or embedded feed summaries. No image files are
downloaded, stored or proxied by the website server. The browser loads them
directly from publishers with native lazy loading and no referrer. Missing,
blocked or failed images produce a text-only card. Aggregator publisher icons
are not used as headline photos.

In **Admin → Site settings**, use **Photo feed · show RSS photos in Latest News**
and save settings to enable or disable photos globally. The flag is stored with
the website settings in the existing bridge database. Turning photos off strips
image URLs from public news responses; open news tabs detect the flag and
remove thumbnails on their next version check. Turning photos on restores the
RSS references. Settings-only edits do not clear the saved news snapshot.

The bridge accepts the boolean `rss_images_enabled` (default true for older
website clients). Deploy this small schema extension before the website UI.
It does not change Telegram forwarding, moderation, credentials or other bot
settings. Existing archive records may have no image URL; photos appear where
the current RSS snapshot provides them.



### Compact filters and two scheduled email digests

Latest News uses Source, Sector and Region dropdowns with search, Clear filters and a separate News History control. Publisher order/counts, seven-story pagination, history, filters and the news-refresh scheduler retain their existing data paths.

Owner → Email digest provides a global sending switch plus independent Morning and Evening switches, editable send times and publication start/end times. New schedule defaults are 08:00 and 20:00 in Asia/Kolkata, covering 00:00–08:00 and 00:00–20:00. Existing saved one-digest schedules retain their current evening time and enabled state until the owner saves the two-slot configuration; the new morning slot starts off. Explicitly set the desired times and enable each slot, then Save schedules.

Story windows use publisher publication timestamps, not collection/import timestamps. The start is inclusive and the end exclusive. For a scheduled send, the latest complete range ending no later than that send is selected. A start later than the end spans midnight; equal start/end times cover the preceding 24 hours. Missing publication timestamps and disabled publishers are excluded. An empty range or a range containing no newly available stories produces no email. Overlapping ranges repeat earlier stories when new stories are also present, so use 08:00–20:00 for evening if you want disjoint morning/evening windows.

All matching archived stories are selected and duplicates removed. Up to twenty appear in the email body; when longer, a UTF-8 text attachment contains the complete matching list with original links, publisher, publication time and usable publisher briefs. There is no twenty-story or one-thousand-story selection cap. The attachment guard fails closed above 12 MB of raw text rather than silently omitting stories. Previewing an email sends nothing. Tests send only to the configured verified owner after the existing explicit confirmation.

The bridge adds `news69_email_slot_editions` through the existing metadata/create_all initialization; it does not drop or alter existing email, subscriber or bot tables. The complete story list is stored once per edition; subscriber outbox rows reference it rather than duplicating the full list. Stable date+slot edition keys and per-subscriber outbox keys prevent repeats even when a send time is edited. A slot is checked again at claim and immediately before submission, so pausing it blocks pending work. Existing confirmation, unsubscribe, bounce/complaint, lease/retry, provider idempotency and 300-send rolling allowance checks apply to both slots. Confirmations and owner tests share that allowance. No paid upgrades or overages are enabled.

Deploy the bridge before the website. Keep the existing news-refresh cron unchanged. The separate email scheduler must call `POST /api/tasks/send-digest` with its existing `Authorization: Bearer <EMAIL_TASK_SECRET>` header every five minutes (or at both configured send times, with retries within four hours). Do not put the secret in the URL. The website evaluates the saved timezone and two schedules; it does not require a browser to be open. This change does not create or modify the external scheduler, change credentials, enable live delivery, or send development emails.

Validation uses a fake Brevo provider and an isolated SQLite store. To run the coordinated email tests, set `NEWS69_EMAIL_BRIDGE_PATH` to the companion bot repository's `k69-telegram-bot/app` and run `python -m pytest tests/test_email_digest.py`. Run `node tests/js/email_schedule.test.cjs` for the owner-control test and `node tests/js/email_forms.test.cjs` for consent/confirmation/unsubscribe browser logic.

