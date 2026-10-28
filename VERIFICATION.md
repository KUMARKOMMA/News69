# Verification record

Verified on **27 October 2026**, with Python **3.12.14**, Flask **3.1.3**, yfinance **1.7.0**, feedparser **6.0.14**, curl_cffi **0.17.0** and Waitress **3.0.2**. `requirements-lock.txt` records all installed package versions. The code targets Python 3.11+, but this run used Python 3.12.

## Automated checks

- **42 offline unit/integration tests passed.** Coverage includes configuration validation, dotenv precedence, exact TTL boundaries, stale access, eviction, mutation isolation, concurrent refresh coalescing, sanitized errors, API validation, quote parsing, FYERS mapping, RSS parsing/deduplication/tagging, calendar decision-day extraction, daily-summary caching and no calls when Gemini is disabled.
- JavaScript syntax check passed with `node --check static/js/app.js`.
- `pip check` passed with no broken dependency requirements.
- Flask served the HTML template and both static assets successfully through its test client.
- A current-yfinance compatibility issue was corrected: formatted metadata timestamps can be datetime objects, not just epoch numbers. A regression test covers this and validates session-close time conversion.

## Real network/API checks

All three data endpoints were exercised concurrently through Flask with actual upstream requests, bounded to eight seconds per HTTP request.

| Check | Observed result |
| --- | --- |
| `/api/quotes` | HTTP 200, all 15 required instruments returned usable prices |
| `/api/news` | HTTP 200, partial status; 173 deduplicated headlines available in the aggregate |
| CNBC Markets | Available |
| Economic Times Markets | Available |
| Livemint Markets | Available |
| Yahoo Finance ticker RSS | Available |
| Nikkei Asia | Available |
| Investing.com | Available |
| Moneycontrol | HTTP 403; unavailable note shown |
| Reuters Business | Disabled/unavailable until a working RSS URL is configured |
| `/api/events` | HTTP 200; 36 upcoming events after date filtering |
| Fed, ECB, BoJ, RBI official calendars | All available in the final live run |
| AAPL, MSFT, NVDA, AMZN, GOOGL, META, TSLA earnings | Date retrieval succeeded; future dates shown as estimates |

Some early Yahoo/RBI requests timed out; later requests succeeded. These results describe this test environment at the verification time, not a guarantee of future provider availability. RBI's final official dates were used to update its fallback snapshot. Yahoo and RSS availability can vary by network/host. Upstream yfinance/pandas emitted deprecation warnings; the tested calls still completed successfully.

## Browser checks

The managed browser preview cannot run the external Python virtual environment directly. Browser QA therefore used the **exact Flask-rendered HTML/CSS/JavaScript**, served in a temporary preview harness with captured live API responses. The harness implemented API filtering over those captured records. It is not included in the deliverable and is not a public deployment. Actual Flask service/API checks were performed separately as described above.

Verified in the browser:

- Desktop layout with 10 index cards, the left news column and right asset/calendar column.
- Light/system default and explicit dark theme.
- India region filtering; keyword search reduced matching headlines correctly.
- Earnings-only calendar filter.
- 390-pixel mobile frame: two-column index layout, readable controls, and no horizontal overflow (375-pixel content width after the scrollbar; scroll width also 375).
- Hostile test headlines/summaries containing image/script/SVG markup rendered as literal text. The news DOM contained **zero injected image/script/SVG nodes**, and a `javascript:` URL produced **zero unsafe links**.

No application-origin JavaScript errors were observed. Browser-extension metadata messages were unrelated to the app.

## Optional integrations and deployment limits

- FYERS: provider adapter and response mapping tested using controlled responses. No real FYERS credentials were supplied, so account authorization, entitlement and live Indian quotes through FYERS remain unverified.
- Gemini: disabled by default; daily cache and API-response handling tested with a mocked response. No Gemini call or paid AI usage occurred.
- Docker/Render/Railway: configuration and deployment guide supplied. No image build, hosted deployment or account creation was performed.
- Redis: a documented backend interface/migration path is provided; a Redis adapter is not implemented or claimed.

## Source repair — 28 October 2026

Reuters and Moneycontrol now support explicitly labelled, publisher-checked Google News RSS delivery. Moneycontrol retains direct-first fetching; its direct endpoint still returned 403. Reuters defaults to aggregator delivery unless an authorized direct feed is configured. Three regression tests cover publisher-domain filtering, fallback caching, and the direct Reuters override. Earlier unavailable-source results above describe the original build.

Repair verification: 45 tests passed. Live requests returned 60 recent Reuters items and 60 Moneycontrol items through their labelled Google News routes.

## K69 update — 28 October 2026

49 tests pass after adding section tabs, contact details, USD/INR, Indian results notices and the red/gold/cyan theme. Live checks returned USD/INR and nine upcoming NSE financial-results board notices. Session ranges use available intraday chart bars. Browser QA with captured API data verified the new branding, tab switching, contact content, and theme. News requests now allow 90 seconds on the browser while upstream calls remain capped at eight seconds.

## Weekly report and section update — 28 October 2026

57 tests pass, including week/year boundaries, pre-week closing-price baselines, holidays, missing prices, historical RSS date windows, balanced headline selection, cache rollover and the new API/template sections. JavaScript syntax and unique tab/panel IDs were checked. The live weekly API returned all 16 market comparisons and 14 dated headlines for 19–25 October 2026; three regional Google News searches timed out, so coverage was explicitly marked partial. No paid AI calls were made.

Browser QA used the exact Flask template/assets with captured API responses. It verified the independent Assets/Horizon tabs, live top-right IST clock, two-line brief layout and the weekly report's 16 market cards/14 stories. The 390-pixel mobile frame had equal client and scroll widths (375 pixels after its scrollbar). Publisher excerpts remain source-grounded; headline-only feeds are labelled as headline briefs. Weekly results use Yahoo history even when live Indian quotes use FYERS. The report describes co-occurring news and price movements without attributing causation.

## Source-grounded article summaries — 28 October 2026

74 tests pass. Coverage now includes rejection of repeated-title/earnings-summary wrappers, public article descriptions, selected article sentences, restricted/paywalled bodies, mismatched pages, private IP/DNS responses, unsafe redirect targets, robots denial, bounded/coalesced jobs, negative caching, and known-ID-only API routing for both News and Last Week. JavaScript syntax and dependency checks passed. A real Trafilatura run over a controlled article fixture produced a distinct 26-word summary.

Browser QA used controlled, explicitly labelled fixtures to verify a successful article-derived summary and the unavailable-content state. The success text differed from the headline; the failure state did not repeat it. Live article fetch checks were attempted for Reuters, Investing.com and Livemint, but public DNS validation failed in this workspace before fetching publisher pages. Those live extraction paths therefore remain unverified here; no DNS/access-control check was bypassed. Actual publisher accessibility and Google News destination resolution can vary on Render. The implementation does not guarantee a summary for every article.

Article summaries are extractive and source-grounded, without an AI API call. They load lazily for visible cards, keep original links, and cache only the short result. Protected, unsupported, opaque or unavailable content is labelled unavailable. The earlier headline-only fallback is removed. Cache identity includes the URL, title and publication timestamp to avoid reusing summaries after headline changes.
