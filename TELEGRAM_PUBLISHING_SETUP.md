# News69 RSS → Telegram publishing

## Release and activation

Deploy the coordinated bot branch before the website branch. Both default to publishing off; no real messages were sent in development. The existing News69 refresh job and credentials remain unchanged.

The bot uses its existing Telegram identity and private database. A new `news69:rss-publishing:v1` cache record holds settings, audit, queue, claims and duplicate keys. It does not reset or alter existing tables, subscribers, Telegram website copies, moderation rules or timers.

In the bot Render environment, `NEWS69_PUBLISH_ENABLED=false` (the default) blocks all outgoing publishing and does not start a publishing worker. After approval to send real messages, set it to `true` and redeploy the bot. This does not enable the saved owner switch automatically.

Open News69 owner dashboard → **News → Telegram**. Check the destination public channel (default @news69k). The existing bot must be an administrator with `can_post_messages`, or the channel creator. Check access and Preview do not send any messages. Select individual posts or grouped digests, all/selected enabled publishers, a region and optional publisher briefs. Save an enabled configuration only when ready to post.

The first successful RSS snapshot after enabling or saving settings establishes the baseline and sends no old headlines. Later successful scheduled refreshes enqueue newly seen stories. This does not backfill news already present at activation. Website visitors, manual saved-news reloads, Telegram imports and previews never enqueue publishing.

Pausing cancels pending messages. Pausing the existing destination remains possible if Telegram permissions are temporarily unavailable. Settings revisions prevent conflicting saves. Changing destination or filters cancels unsent work and starts a fresh baseline. In-flight messages cannot be recalled. This outbound destination is independent of the website's Telegram import source.

## Queue and delivery semantics

- Existing bridge bearer authorization, owner sessions, origin checks and CSRF remain required. Publishing APIs are not public owner controls.
- The bot worker uses the existing private store. PostgreSQL locks the queue's cache row across claims/configuration writes, including overlapping instances during deployments. One send may be in flight at a time.
- Messages are plain text with original HTTP(S) article links and publisher attribution. Only usable publisher/extracted briefs are included, never AI-invented text. Link previews and paid broadcasts are disabled. Digests contain at most 10 stories and split within Telegram's UTF-16 message limit.
- Duplicate checks use canonical article links and normalized exact headlines, scoped to the destination. Keys are retained for eight days beyond their last snapshot appearance. Similar stories with different URLs and headlines may still be published separately.
- Outgoing messages end with `News69 RSS · #N69RSS`. The channel importer ignores that marker, including replayed/edited updates that keep the marker, so generated posts do not re-enter the website's X feed. Do not remove the marker from automation output.
- One claim per 1.1 seconds; the server respects Telegram RetryAfter with at most five attempts. A network timeout or interrupted send becomes **uncertain**, not automatically retried: sendMessage has no client idempotency key. This avoids blindly duplicating posts at the expense of possible omissions. Inspect the channel before any manual repost; automatic replay controls are deliberately absent.
- Pending messages expire after 24 hours. Up to 2,000 active/uncertain jobs and 50,000 duplicate keys are allowed; a full queue rejects a new batch without consuming its duplicate keys. Latest 200 terminal jobs are retained for review. Counts reflect retained queue/history, not lifetime totals.
- The worker polls every ten seconds when idle and recovers pending work after restart. A sleeping/suspended free instance can delay delivery. No new paid hosting resources are needed.
- A Telegram publishing handoff failure is reported separately in authenticated refresh status and does not mark a successfully saved news refresh as failed. A subsequent successful refresh retries the snapshot safely.

## Validation

Targeted tests cover default/server gates, baseline and duplicate persistence, publisher/region filtering, safe message composition and length, optimistic revisions, concurrent claims, durable SQL storage and rollback, retries/uncertain sends, source-loop suppression, existing channel expiry, owner/CSRF route guards and scheduled archive-confirmation ordering. Telegram responses are mocked. No production configuration, destination, channel permissions or live posts were changed. Real PostgreSQL and live posting are not exercised by the local SQLite tests.
