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


## Two independent delivery channels

The owner News → Telegram section has Channel 1 and Channel 2. Channel 1 retains its existing settings, baseline, queue and delivery records. Channel 2 starts blank and paused. Each channel has its own publishers, region, format, brief switch, sending interval, revision, baseline, queue, history and deduplication state. Identical destination usernames or verified chat IDs are rejected.

Deploy the coordinated bot bridge update first, wait for the previous bot instance to drain (at least two minutes after the new deployment is live), then deploy the website. Do not save second-channel settings during overlap with an older publisher process: older versions do not understand its stored state. Old websites continue using Channel 1 during rollout; the new website supports an old bridge for Channel 1 and disables Channel 2 until supported.

In owner administration, choose Channel 2, enter its public @username, add @Pikinavbot as a channel administrator with posting permission, and use Check channel access. Choose its filters and interval, preview, then enable and Save settings when you want real delivery. Saving one channel never edits the other. Configuration is stored in the existing publisher cache row in PostgreSQL; no database migration or credentials are required. The existing NEWS69_PUBLISH_ENABLED gate and scheduled news job remain unchanged. No new channel is subscribed or enabled by the deployment.

The first scheduled snapshot after enabling or changing filters establishes that channel's baseline without replaying old news. An interval-only edit preserves that channel's pending jobs. Pausing cancels only its unsent work; already-sending messages cannot be recalled. Ambiguous delivery remains uncertain instead of automatically retrying. The worker alternates ready channels, preserving individual rate limits. One channel with no ready jobs does not prevent delivery to the other.

Rollback: pause Channel 2 and drain all sending work before reverting the bot to a pre-two-channel version. Those versions do not preserve the additional state on write; export the publisher cache row privately if retaining its records is required. Website-only rollback is compatible with the updated bridge, but an old UI only controls Channel 1; pause Channel 2 before doing so if desired.



## Group and supergroup destinations

Either destination now accepts a public channel/supergroup username or a negative numeric chat ID, for example `@publicgroup` or `-1001234567890`. Basic/private groups use their actual negative chat ID; an invite link is not a chat ID and is rejected. Positive IDs/private-user chats are not supported. Add @Pikinavbot to the intended group first. Access checks use Telegram getChat/getMe/getChatMember only and never send a message.

Channels still require administrator posting rights. Group administrators can publish; ordinary and restricted bot memberships must have explicit effective permission to send messages. Left, removed, banned or muted bots are rejected. If group photo permission is unavailable, publishing uses text with the original article buttons. Existing Telegram import-source configuration still supports its original channel rules; publishing group support does not change imports.

The persisted destination ID is checked again before every send. A username resolving to a different chat will not redirect queued messages. Duplicate destinations are rejected by verified chat ID even when entered once by username and once numerically. After a group upgrades to a supergroup and its ID changes, recheck and save the new ID; old queued messages are never silently moved. Forum groups use the default/general topic; selecting a specific topic is outside this release.

Deploy the coordinated bot update before the website. Existing saved channel settings continue to work. Deployment does not enable any new group or issue a real test post. Then Owner → News → Telegram → Destination 1 or 2 → enter the group username/ID → Check destination access → choose settings → enable and Save when ready for real delivery.
