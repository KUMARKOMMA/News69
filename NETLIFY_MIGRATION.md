# News69 Netlify migration

This branch keeps the existing Render service and `main` branch unchanged. The Netlify version serves the existing HTML/CSS/JavaScript as static files, runs the public API and owner dashboard as Netlify Functions, and stores News69 settings, cache snapshots, article briefs, Telegram website copies, and rolling news history in the `news69-primary` Netlify Blobs store.

## Deploy preview

1. Create a Netlify site from the `codex/netlify-migration` branch of `KUMARKOMMA/News69`.
2. Use the repository's `netlify.toml`; the build renders the existing Jinja templates into `public/` and bundles the Node functions.
3. Add the environment values below before using the owner dashboard or bot bridge. Mark credentials as secrets.
4. Check `/api/health`, `/api/news`, `/api/quotes`, `/api/events`, `/api/weekly`, `/api/telegram`, and the `/admin` login page on the Netlify deploy-preview URL.
5. Do not point the owner bot at the preview. Netlify deploy previews share the site's Blobs store with production deployments; use preview builds for read-only checks until cutover.

## Netlify environment

Copy values from the existing Render service without displaying them in chat or committing them:

- `NEWS69_ADMIN_BRIDGE_SECRET`: the existing shared secret used by the owner bot's `/bridge/news69/session` endpoint.
- `NEWS69_BOT_BRIDGE_SECRET`: a secret shared with the bot for authenticated Telegram state synchronization. It may reuse the existing bridge secret.
- `NEWS69_ADMIN_BRIDGE_URL`: optional; defaults to `https://telegram-bot-multi-user.onrender.com`.
- `NEWS_REFRESH_SECRET`: optional. Only needed if the external cron job will call `/api/tasks/refresh-news`; Netlify also schedules a news refresh every 10 minutes.
- `GOOGLE_ANALYTICS_ID`: defaults to the current public ID `G-X67QQ3T58D`.
- `GEMINI_ENABLED`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `ARTICLE_AI_ENABLED`, `ARTICLE_AI_MODEL`, `ARTICLE_AI_DAILY_LIMIT`: copy the existing opt-in AI settings only if summaries should run on Netlify.
- `EARNINGS_SYMBOLS`: optional; defaults to the existing US earnings list.
- `REUTERS_RSS_URL`: optional direct-feed override.
- `QUOTE_PROVIDER`, `FYERS_CLIENT_ID`, `FYERS_ACCESS_TOKEN`: optional FYERS configuration. The default provider remains Yahoo Finance.

Do not add Supabase or database connection variables to this site.

## Required owner-bot coordination

The bot stays in its separate repository and remains on its current Render service. The website migration needs a coordinated bot update before owner sign-in and Telegram copies can work on Netlify:

1. Change `/owner/news69-login` to redirect the existing one-use, 60-second ticket to `${NEWS69_PUBLIC_URL}/admin#ticket=...`. Keep the existing ticket memory, expiry, one-use behavior, and authenticated `POST /bridge/news69/session` exchange. Netlify calls that endpoint using `NEWS69_ADMIN_BRIDGE_SECRET`; this keeps the current one-use bridge check intact.
2. Add `NEWS69_PUBLIC_URL` to the bot's environment after the Netlify production URL exists.
3. Have the bot read `GET ${NEWS69_PUBLIC_URL}/api/telegram/config` with `Authorization: Bearer <NEWS69_ADMIN_BRIDGE_SECRET>` and apply the returned source and moderation settings. Poll on startup and after changes; a periodic poll can recover from missed updates.
4. Have the bot publish website-copy snapshots with `POST ${NEWS69_PUBLIC_URL}/api/telegram/ingest`, authenticated by `NEWS69_BOT_BRIDGE_SECRET`. Send the selected source, moderation state, feed pause state, and up to 50 published website copies with their original publish and expiry times. Preserve bot-side moderation and Telegram actions.
5. Before cutover, export the existing saved owner settings, Telegram copy/moderation state, and seven-day archive from the bot bridge and send one package to `POST ${NEWS69_PUBLIC_URL}/api/migrate/import` with the same bearer authentication. The endpoint accepts that import only once. This avoids starting Netlify with default settings or an empty history.

The bot's existing `/bridge/news69/state`, `/bridge/news69/telegram`, and `/bridge/news69/history` endpoints remain available for the migration/export step. Do not remove them until the Netlify state and owner login have been verified.

## Cutover checklist

- Verify the Netlify preview against the current public site and imported settings/history.
- Update the bot redirect and synchronization URL to the final Netlify URL.
- Confirm owner sign-in, source edits, moderation, post timers, and a fresh channel snapshot.
- Confirm scheduled refresh completion in `/api/tasks/refresh-news/status` and validate the affected pages.
- Only then change the public domain or promote the Netlify site. Keep Render running until that check is complete so it remains a rollback target.

Netlify Blobs are key/value storage rather than a relational database. Each value is capped at 5 MB; history is stored by UTC day and the archive prunes old days. The migration uses strong consistency for site state and cache reads.
