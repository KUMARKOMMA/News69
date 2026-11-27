# News69 Cloudflare preview

The preview stores News69 records in a Cloudflare D1 database and runs queued background work from a one-minute Cron Trigger. It does not require an R2 bucket or Cloudflare Queues.

The workflow creates a database named `news69-state-preview` if needed, applies `schema.sql`, injects its database ID into the deployment config, and publishes the Worker and static site. Cloudflare API credentials belong in GitHub Actions repository secrets.

For local development, run `npm ci` at the repository root, then from `cloudflare/` run `node prepare.mjs` and `npx wrangler@4 dev`. A complete local preview also needs the built static site at `public/`.

Preview email and Telegram publishing remain paused. Before production, migrate private records to a separate production D1 database, including subscriptions, consent, suppression lists, settings, history, publication receipts, and tab locks. Verify sign-in, tab locks, queued refreshes, delivery scheduling, storage usage, and Worker CPU limits before changing production routes.
