# News69 reviewed fixes

The preview uses fictional news and simulated delivery. Its dashboard exercises the visitor flows. The Flask and Worker regression tests exercise the queue, import, provider failure and database paths in isolation.

## Production rollout after owner approval

1. Record the live Render commit and Worker version, current tab access and collection intervals, the Telegram queue and sending watermark, and recent request and D1 usage. Confirm that a backup can be read before enabling either storage switch.
2. Deploy compatible readers with both storage switches unset. Keep the existing tab, collection and delivery settings. Check Latest News, News History, Last Week, X and admin sign-in. Check for new provider errors and unexpected sends over at least one scheduled collection.
3. Rehearse the publishing conversion with a copy sized like the current queue. Compare both destinations’ seen IDs, pending and in-flight jobs, revision and next send time. After approval for this step, enable `NEWS69_PUBLISHING_PARTS=true` in the Worker. The next successful queue write converts it in one transaction. Compare again before advancing. Track D1 reads and writes alongside queue growth. The existing 4.8 MB application limit on the full logical record still applies.
4. Rehearse archive writes separately with `NEWS69_ARCHIVE_SHARDS=true` in the test database. Compare daily story IDs, counts, News History, Last Week and export contents. After approval for this step, enable the writer in production. Existing daily records remain readable. They may expire normally. If a day needs backfilling, `node scripts/archive_shards.mjs copy YYYY-MM-DD OFFSET` prints a bounded copy statement. Start at offset 0 and advance in batches of 50. The command only prints SQL. Inspect the output against a copy first. Use `node scripts/archive_shards.mjs verify YYYY-MM-DD` to generate a comparison. Require matching counts and zero differences. Retain the original daily records through verification.
5. Compare reads, writes, storage and delivery volume with the baseline before enabling the next stage. Pause if posts are missing or duplicated, public pages regress, or projected usage exceeds available allowance.

## Recovery

Before either conversion, the recorded previous application versions are the recovery point. After a conversion, keep the compatible storage readers. Unsetting the archive switch returns new archive writes to the daily record while smaller archive records remain visible. If a daily record is close to capacity, pause new archive writes until the smaller-record writer is ready again.

Unsetting the publishing switch prevents a new conversion. An already converted queue continues using the split format so the next update cannot overwrite its jobs or seen IDs. To return to a release that only understands the prior format, first pause the relevant writer and reconcile all records created since the backup. Rehearse the restore and verify counts and sizes before switching readers.
