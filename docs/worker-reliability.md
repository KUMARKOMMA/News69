# News69 Worker reliability checks

This update keeps the existing one-minute trigger, owner settings, sender switches, cutover time, archive storage mode and D1 schema. There is no migration command or manual queue replay.

## Scheduled work

The five-minute boundary checks which datasets are due. Each of the five existing ticks can drain one queued dataset. X import, standard publishing and email retain their existing boundary checks. A slow bulk sender can leave a queued collection for the next tick. Compare the last successful save for each section with its own interval and allow for queue time.

The bulk channel can now attempt up to three posts on each of four minutes per five-minute period. Check the age of the oldest pending job during busy periods. A burst larger than twelve jobs can carry over. The prior revision, cutoff, time window, retry delay and destination checks still apply.

A sender reserves one job, saves its receipt and reserves at most one successor in the same conditional write. A missing or ambiguous receipt stays uncertain. Never replay an uncertain job based on its database status alone. A provider receipt does not prove a subscriber read a message.

The existing split manifest may include an idle flag for each destination. A pending or sending job clears that flag during the same transaction. A missing flag forces a normal check. A delivery write preserves all untouched parts, including the seen IDs for both destinations. When inspecting a job array, concatenate only that group's chunks in numeric suffix order. Keep recipient, channel and message details out of reports.

## Providers

A stale default Moneycontrol feed can recover through the publisher's dated English business listings. Repeated Google News 503 responses for the default Reuters query can switch the next query to a narrower business search. Each route keeps its existing retry schedule. Cached headlines and older recovered listings stay out of the publishing queue. Check both the latest publication date and the last successful collection.

A US earnings estimate requires a matching quote title and a single valid date in the earnings field. If the provider fails, inspect the number of dates actually checked by Nasdaq. A partial or failed lookup cannot establish that there are no earnings.

## Database checks

Each legacy day's compact history key list is reusable only at the same version as that day. Shards remain visible. Expiration removes the index with its day. A newly written day can be one revision ahead until the next successful lookup.

For a low-cost aggregate check, read metadata by key before expanding any story arrays. The following query uses one lookup per day. A missing index is expected during warm-up.

```sql
SELECT count(*) AS days,
       sum(i.version=h.version) AS current_indexes,
       sum(i.version IS NULL) AS missing_indexes,
       sum(CASE WHEN i.version<>h.version THEN 1 ELSE 0 END) AS outdated_indexes
FROM news69_state AS h
LEFT JOIN news69_state AS i ON i.key='history-keys:' || substr(h.key,9)
WHERE h.key GLOB 'history:20??-??-??'
  AND h.key >= 'history:' || date('now','-7 days');
```

For a deep comparison, materialize the distinct retained IDs once and use a set lookup. A correlated scan over the entire archive for each headline can consume millions of row reads in one diagnostic query. Use the D1 query breakdown to separate diagnostic costs from recurring application usage.

## Recovery

Follow the release checks in this directory. Compare the active version, production database binding, inherited secrets by name, plain settings, rate limits, compatibility flags, trigger and owner settings before and after cutover. Verify natural collections and aggregate job counts. Do not trigger a test delivery.

Worker v45 can read the same split manifest and history rows. It ignores the optional idle flags and key indexes. To recover from a regression, restore the prior compatible Worker version while retaining the database, subscriber choices, publishing watermarks and acknowledgements.
