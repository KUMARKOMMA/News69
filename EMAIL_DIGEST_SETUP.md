# News69 daily email digest — launch runbook

This is a local implementation for review. No deployment, real subscriber or live email was created. The default delivery gate is false and the persisted daily schedule is paused.

## Verified source

Website repository: KUMARKOMMA/News69, actual Render branch `codex/poch69-admin-login`, inspected live revision `5bb1accf6046800d9a0d8ee09860e6cb198179f8`. Render service `srv-dbgobh8u01pc73amiqs0`, `python serve_poch.py`.

Coordinated storage repository: KUMARKOMMA/telegram-bot-multi-user, branch `main`, inspected revision `ef77ba7366fbf8f06eeec1993dade13025f92682`. Changes are restricted to new email tables and authenticated private bridge operations. No Telegram configuration, handlers or forwarding rules change.

## Behavior

Latest News adds a themed email signup button beside Reload saved news. Consent starts unchecked. Successful requests have the same response for existing, new and rate-limited valid addresses. Confirmation expires after 24 hours. Confirmation requires a deliberate click. Emails and tokens are not placed in browser storage.

A confirmed subscriber gets at most one digest per schedule-local calendar date. Default is 20:00 Asia/Kolkata. The owner can change time/timezone or pause digests. Confirmation requests continue while daily digests are paused; the environment delivery gate disables all sending and new signup. Unsubscribe and reputation webhooks continue to work while paused.

Digests use existing saved news, enabled sources, original links, publisher names and publication times. They never fetch full articles, use AI to invent missing briefs, or download images. Up to 20 deduplicated stories are selected, with a link to the remaining website news; emails are shortened to stay below 65 KB HTML. Empty news days are skipped. Existing market, Telegram and news refresh behavior is preserved.

## Credentials and verification required

Set these privately through Render environment settings only after deployment approval; never paste secrets in chat or commit a populated .env:

| Variable | Purpose |
| --- | --- |
| EMAIL_DELIVERY_ENABLED | Keep `false` until separate real-email approval |
| BREVO_API_KEY | Brevo HTTPS API credential |
| BREVO_SENDER_EMAIL | Active verified Brevo sender |
| BREVO_SENDER_NAME | Display name, default News 69 |
| EMAIL_OWNER_EMAIL | Fixed owner test recipient, also verified as an active Brevo sender |
| EMAIL_POSTAL_ADDRESS | Sender postal/business address displayed in each email |
| EMAIL_TOKEN_SECRET | Independent random secret, minimum 32 characters |
| EMAIL_TASK_SECRET | Independent minimum-32-character scheduler bearer token |
| EMAIL_WEBHOOK_SECRET | Independent minimum-32-character webhook bearer token |
| ADMIN_ORIGIN | Existing canonical HTTPS website origin, used for all email links |
| NEWS69_ADMIN_BRIDGE_SECRET | Existing shared private bridge credential; do not rotate unnecessarily |

Generate each new secret privately using `python -c 'import secrets; print(secrets.token_urlsafe(48))'`. Do not share the output. Keep the token secret backed up; existing stored link hashes survive rotation, but unnecessary rotations are discouraged.

In Brevo, verify sender ownership and authenticate a domain you control using the exact Brevo-provided verification, DKIM and DMARC DNS records. Render's onrender.com domain is not your DNS zone. If using a personal email sender, check Brevo's current acceptance and deliverability requirements. No sender ownership or domain verification was performed in development.

Brevo Free currently offers 300 emails/day with no rollover. Confirmation and owner test emails consume this allowance too. The application requires a verified Free account and active transactional relay, checks live provider credits before every send, and reserves at most 300 attempts per rolling 24 hours in the shared database. Retries consume local allowance conservatively. No purchase, upgrade or overage API exists in this feature. Other applications sharing the Brevo account can consume credits between checks; use a dedicated account/project and disable any provider-side paid upgrade/auto-recharge settings. Provider free limits remain the final guard. An observed paid plan stops application sending.

## Deployment order — requires approval

1. Review the two separate patches and take the existing database's normal backup.
2. Deploy the coordinated bridge patch first. Store initialization adds only prefixed `news69_email_*` tables through existing SQLAlchemy metadata and applies the existing database RLS/revoke protections. Existing tables are not reset or altered. Confirm private bridge health without real emails.
3. Deploy website code from the verified deployment branch with EMAIL_DELIVERY_ENABLED=false. Do not switch branches based on repository default alone. Confirm existing owner login, CSRF, saved feeds, quotes, Telegram imports and database access.
4. Review owner > Email digest, rendered preview, setup status and counts. No test mail can be sent with the live gate off.
5. Configure credentials/sender verification and webhook below. Obtain separate real-delivery approval before changing EMAIL_DELIVERY_ENABLED to true or pressing Send test. Test sends only target the configured verified owner; they do not subscribe the owner. Maximum three distinct owner tests per rolling 24 hours.
6. After real-delivery approval, explicitly opt in a controlled address, confirm, unsubscribe and check provider logs. Enable the owner schedule only when satisfied. Never import existing website or bot users as subscribers.

## Independent external scheduler

Create a NEW cron-job.org job; leave the existing refresh-news job and NEWS_REFRESH_SECRET untouched:

- URL: `https://news69.onrender.com/api/tasks/send-digest`
- Method: POST. No request body required.
- Header: `Authorization: Bearer <EMAIL_TASK_SECRET>` (replace privately).
- Frequency: every five minutes, enabled only after approved setup.
- Daily schedule: configured inside owner > Email digest (20:00 Asia/Kolkata default); scheduler frequency controls how quickly due jobs/retries are picked up.
- A 202 response means a background run was accepted, not that every recipient was delivered.
- Authenticated status URL: `/api/tasks/send-digest/status`; owner history persists across process restarts.

Each run handles at most 20 outgoing messages; subsequent five-minute runs continue the durable queue. At 300 confirmations/tests/digests per day, allow reserved capacity for new signups; subscribers beyond available quota may not receive a digest that day. Digests expire after four hours or the local day's end. A larger subscriber base requires a separately approved provider/capacity plan. A sleeping or restarting free instance can delay execution; HTTP scheduler responses alone are not an end-to-end delivery guarantee.

## Brevo webhook

Create a transactional webhook for `https://news69.onrender.com/api/email/webhook`. Configure Brevo bearer authentication with EMAIL_WEBHOOK_SECRET; this endpoint does not accept unauthenticated events. Brevo supports webhook auth through its API; if the dashboard omits auth configuration, use the provider API privately. Use a dedicated secret, not the scheduler or owner credential.

Subscribe to delivered, hard bounce, soft bounce, spam, unsubscribed, blocked, invalid and error events (plus deferred/sent if desired). The subscription API uses names such as `hardBounce`; payloads use `hard_bounce` and `invalid_email`. Both forms are handled. API shape and current guidance: https://developers.brevo.com/docs/secured-webhooks and https://developers.brevo.com/docs/transactional-webhooks .

Webhooks are replay-deduplicated, require matching known message/tag and recipient, and ignore other applications' mail. Hard bounces, complaints and provider unsubscribes immediately suppress future queued email. Provider soft bounces are recorded, never manually resent by this application. Late delivery events cannot undo suppression. Already accepted/in-flight messages cannot be recalled.

## Reliability, privacy and operations

The database owns consent timestamps, status, token hashes, edition dates, unique outbox records, leases and atomic quota reservations. PostgreSQL uses a singleton row lock for cross-process serialization; SQLite coordinated tests also cover concurrent reservations. Production Postgres migration/concurrency still requires staging verification; no live database was changed here.

Retryable failures reuse the same UUID idempotency key and immutable payload, max three attempts within ten minutes. This is deliberately shorter than Brevo's documented idempotency retention. A worker lost during send or an ambiguous expired retry is marked uncertain, not blindly resent. Inspect uncertain/accepted_unknown records in Brevo logs; no automatic administrative replay is provided. Delivery history distinguishes provider acceptance from confirmed delivered webhooks.

HTTPS external calls have eight-second timeouts and sanitized errors. Never log token-bearing query strings or request bodies at a reverse proxy; RFC 8058 one-click unsubscribe necessarily carries an opaque token in its URL. Human confirmation/unsubscribe links use fragments, cleared before requesting API actions. Private/token pages use no-store, no-referrer and noindex. Subscriber lists are never public; owner controls show aggregates and redacted history only.

Delivery/edition/webhook history retention is 180 days, quota rows three days, rate-limit attempts 24 hours, cleaned during claim operations. Consent and minimal suppression/token records persist to honor choices. Apply the site's actual privacy/contact/retention policy and applicable sender requirements before launch. `/email/privacy` explains this flow; no consent is inferred from ordinary site use.

## Local validation

Use the website's existing requirements plus the coordinated bot requirements and pytest. The integrated website test imports the new private bridge module via NEWS69_EMAIL_BRIDGE_PATH (defaults to the sibling bridge checkout), uses a temporary SQLite database and fake provider, and rejects real network calls.

`python -m pytest tests/test_email_digest.py -q`

Run existing website and bot regressions separately. Four website failures were reproduced on the untouched baseline (old contact literal, old forced manual-refresh behavior, cold source expectation, and old version JSON shape). They are unrelated to this feature and were not worked around by altering current site behavior. Two existing JavaScript harness failures also reproduce unchanged on baseline. See EMAIL_DIGEST_VALIDATION.md for exact results.

References: https://help.brevo.com/hc/en-us/articles/208589409-About-Brevo-s-pricing-plans ; https://developers.brevo.com/docs/heterogenous-versions-batch-emails ; https://developers.brevo.com/reference/getaccount ; https://developers.brevo.com/reference/getsenders . Recheck current limits before enabling production delivery.
