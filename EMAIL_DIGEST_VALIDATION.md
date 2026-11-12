# Daily digest validation — 5 November 2026

Scope: local website + additive private database bridge only. No push, deploy, Render environment modification, live subscriber creation, real provider POST or actual email was performed.

| Check | Result |
| --- | --- |
| Coordinated new email tests | 21 passed, real temporary SQL storage with fake Brevo; external network rejected |
| New bridge authentication/error test | Passed; secret required, errors redacted, oversized requests rejected |
| Full website Python suite | 171 passed + 36 subtests; 4 unchanged baseline failures |
| Full bot Python suite | 193 passed + 20 subtests; one upstream Starlette/httpx deprecation warning |
| Browser-script Node tests | 8 passed, including new signup/action test; 2 unchanged baseline harness failures |
| Python compile / new JavaScript syntax | Passed |
| Both patch whitespace checks | Passed |

Website failures reproduced on the untouched live baseline:

- tests/test_article_ai.py::ArticleAITests::test_contact_link — stale contact literal.
- tests/test_news_manual_refresh.py::ManualRefreshTests::test_api_routes_refresh_to_force_path — old request-time forced fetch expectation.
- tests/test_news_sources.py::SourceTests::test_api_source_validation_and_tabs — immediate cold source response expectation.
- tests/test_news_version.py::NewsVersionTests::test_version_tracks_cache_without_fetching_news — old version-only response shape.

JavaScript harness failures reproduced on the untouched baseline:

- article_briefs.test.cjs — mock context lacks siteConfig.
- telegram_pages.test.cjs — mock context lacks link helper.

New feature coverage includes unchecked consent/CSRF, owner isolation, expiration, no enumeration, persisted registration limits, confirmation, explicit re-subscription, scheduled IST delivery, duplicate edition prevention across worker recreation, empty-day skip, deduplication/selection length, publisher-only briefs, escaped HTML, fixed verified owner tests/caps, free-plan guards, allowance saturation with concurrent claims, immediate unsubscribe before send, key rotation, token privacy headers, 429/timeout retry idempotency, worker loss/uncertain outcomes, authenticated webhook replay and actual snake_case hard/soft-bounce/invalid-address events.

Limits: no real inbox deliverability, production PostgreSQL migration, external scheduler execution or browser screenshot/visual QA was performed. HTML placement was checked via rendered DOM, scripts were exercised with DOM mocks, and templates were rendered in the integrated tests. Complete those launch checks after deployment approval while live sending remains disabled. Credentials, verified sender/domain, postal address, webhook and scheduler are still required. No deployment should be inferred from passing local tests.
