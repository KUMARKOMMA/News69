# News69 full Netlify migration

The candidate branch `codex/netlify-full-move` starts from the latest deployed website branch `codex/poch69-admin-login`, including commit `bd362081f739fe948cb0068d9137affe7c936ed2`. It retains those updates and adds the Netlify runtime. Recheck the source branch before final merge; do not replace it with an older main-based snapshot.

## Runtime

The existing pages are rendered during the build. Public APIs, owner controls, email and Telegram publishing run in Node 22 Netlify Functions. Sources, settings, policies, Telegram website copies, subscriber consent/suppression records, queues and news history use private Netlify Blobs. No Supabase or database connection variable is needed by the new website.

Queues use conditional writes and durable worker leases. Before external submission, a job is marked as sending. An interrupted or ambiguous submission becomes `uncertain` and is not automatically repeated. Telegram destination revisions cancel obsolete pending jobs; a new destination begins with a baseline so old RSS stories are not replayed.

The RSS scheduler runs every five minutes. The delivery scheduler runs every minute only after production delivery is unlocked. Email keeps the two owner-selected slots, publication windows and timezone. A digest shows up to 20 stories and attaches the complete matching list when longer. The Brevo free plan and verified sender are checked before every submission; local reservations are capped conservatively at 300 over a rolling 24 hours. Preview builds never send emails or Telegram posts.

## Configuration

Transfer existing values through hosting secret settings. Never put values in GitHub, chat, URLs or screenshots.

- `NEWS69_ADMIN_BRIDGE_SECRET`: existing owner-bridge/session signing secret.
- `NEWS69_ADMIN_PASSWORD_HASH`: existing Werkzeug scrypt/PBKDF2 password hash. This is a hash, not a new plaintext password.
- `NEWS69_BOT_BRIDGE_SECRET`: authenticated Telegram website-copy synchronization; may reuse the existing bridge secret.
- `NEWS69_PUBLIC_URL`: final canonical Netlify/custom HTTPS origin. Defaults to Netlify's `URL`.
- `NEWS69_ADMIN_BRIDGE_URL`: existing @Pikinavbot service, for its optional one-use login exchange.
- `POCH_NEWS69_SECRET`, `POCH_NEWS69_OWNER_ID`: existing optional @poch69bot one-use login issuer settings. The `/admin/poch` page and authenticated ticket/session endpoints are preserved.
- `NEWS69_TELEGRAM_BOT_TOKEN`: the existing publishing bot's `TELEGRAM_BOT_TOKEN`. Used only for destination checks and sending. The website does not reset its webhook, poll `getUpdates`, or change other bot commands.
- `NEWS69_PUBLISH_ENABLED`: delivery switch. Keep false until cutover.
- `NEWS69_RUNTIME_CONTEXT`: set to `production` in the production deploy context only. Leave unset in previews and development. Netlify's built-in `CONTEXT` is build-only and cannot guard Functions at runtime.
- `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`, `EMAIL_OWNER_EMAIL`, `EMAIL_POSTAL_ADDRESS`, `EMAIL_TOKEN_SECRET`, `EMAIL_TASK_SECRET`, `EMAIL_WEBHOOK_SECRET`: existing email configuration. Preserve `EMAIL_TOKEN_SECRET` so old consent links remain compatible.
- `EMAIL_DELIVERY_ENABLED`: keep false until cutover.
- `NEWS69_LEGACY_DATABASE_URL`: optional, temporary copy of the original bot’s PostgreSQL `DATABASE_URL` for the one-time read-only import. Remove it from Netlify after verifying the import. It is not used by the ongoing website.
- `NEWS69_LEGACY_DATABASE_CA`: optional PEM CA certificate downloaded from the original database provider’s authenticated SSL settings. Used only by the one-time importer, with certificate and hostname verification retained. Remove it with the temporary connection setting after import. Never use an unverified certificate obtained from the failing connection itself.
- `NEWS69_DELIVERY_CUTOVER_READY`: default false. Set true only after data import is verified and old website email/publishing workers are paused.
- `NEWS_REFRESH_SECRET`: existing optional external refresh-job secret. Built-in Netlify scheduling does not require it.
- Existing opt-in Gemini/FYERS settings can be copied when those features are in use. Keep existing provider timeouts and disabled defaults. The public Google Analytics ID remains G-X67QQ3T58D; actual collection needs separate verification.

## Preserve existing private data

A complete read of the original records is required; do not infer an empty subscriber list from an unavailable service.

Preferred when the original PostgreSQL database is reachable: temporarily configure `NEWS69_LEGACY_DATABASE_URL` in Netlify’s secret settings, then use Activity & status → Move saved News69 data → Import from original database. The background reader opens an explicitly read-only transaction, verifies the expected News69 tables, reads only the scoped cache/history/email tables, and imports the same v2 package. Certificate verification stays enabled. Render’s web service can remain suspended while the database itself is reachable. If the database is also paused or unavailable, restore access or use a private export. Remove the temporary connection setting after count verification. No source records are modified.

`scripts/export_legacy_news69.py` reads only the News69 cache keys, seven-day history and News69 email tables from the existing bot database. It uses an existing `DATABASE_URL` environment setting, opens a read-only transaction, and writes a new private file with mode 0600. It does not export connection strings, tokens, passwords or unrelated bot-user data. Run it in an authorized environment that already has access to that original database:

```
python scripts/export_legacy_news69.py news69-private-migration.json
```

Keep the output out of GitHub, public links and chat. If it exceeds the 4.5 MB single-upload limit, do not truncate it; a sectioned import is required before cutover. The current importer deliberately refuses oversized packages.

In the Netlify owner dashboard, open Activity & status → Move saved News69 data. Select the private export, review the record counts, and import it. The upload queues a background job; status is available at `/admin/api/migration/status`. Only an authenticated owner with a valid CSRF token can queue it. The authenticated service-to-service `/api/migrate/import` endpoint accepts the same v2 package.

The importer preserves consent, confirmation/suppression states, legacy unsubscribe token hashes, original post deadlines including cancelled timers, publisher-scoped story IDs/timestamps, destination configuration and pending jobs. Existing `sending` jobs become uncertain to prevent replay. Existing target configuration is backed up before replacement. Retrying an identical package is idempotent; a different package cannot silently replace a completed import. No successful-import marker is written until all parts complete.

## Separate bot coordination

The existing bots stay in their repositories. Website-side compatibility endpoints remain, but suspended bot services cannot forward new channel updates or exchange their own login tickets.

- @Pikinavbot's actual redirect configuration is `NEWS69_WEBSITE_ORIGIN`; point it to the final Netlify origin in the separate bot work.
- Keep its authenticated `POST /bridge/news69/session` one-use exchange intact.
- For website copies, the bot should read authenticated `GET /api/telegram/config` and forward current channel/moderation snapshots to authenticated `POST /api/telegram/ingest`. Keep `NEWS69_BOT_BRIDGE_SECRET` matched. Do not alter the bot's webhook or other commands from the website migration.
- The @poch69bot companion should target the same Netlify origin for `/admin/poch/tickets` and `/admin/poch#ticket`; retain its existing owner-only command gate.
- Before enabling direct Netlify delivery, pause only the old News69 email/publishing workers to avoid two services sending the same posts. Do not stop unrelated bot features.

## Checks before production

1. Compare the candidate with all latest `codex/poch69-admin-login` updates.
2. Build the pages; run the migration/security and existing frontend checks.
3. Verify direct owner login, settings/source read/write, email settings/preview, two Telegram destinations/preview, policies, sector/source filters, images, pagination, NEW expiry, motion, sitemap and crawler discovery.
4. Import and compare counts for saved settings, history, subscriber status and Telegram state. Confirm the source was paused and the target import marker completed.
5. Transfer the required runtime credentials securely, verify provider/destination permissions, and then enable the final delivery switches on production only.
6. Verify a completed scheduled RSS run and delivery activity. Do not send an owner test email without the owner's explicit test action.
7. Merge to main, configure Netlify production to main, wait for a successful deployment and verify the final website. Retain the original service/data as a rollback source; never delete it as part of this move.
