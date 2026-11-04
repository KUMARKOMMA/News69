# Optional News69 control-room access from @poch69bot

Review candidate only. No existing source files, forwarding/cron logic, main branches, Render configuration, or live services were changed.

## What this adds

Send `/news69` in the owner's private chat with @poch69bot. The bot returns an **Open News69 dashboard** button. The link expires after 60 seconds and can be used once. Click Continue to start the existing 30-minute News69 owner session.

`/start`, `/start1`, forwarding commands, cron-job buttons, photo messages and all other updates pass to the original app unchanged. Existing Telegram command-menu registration stays untouched, so `/news69` must be typed; no existing button is replaced. The adapter uses the existing webhook and does not register another webhook or start another Telegram listener.

This opens the current News69 control room: sources/settings, website policy text, Telegram posts/timers, moderation, status and backup controls. It does not add missing article headline editing/pinning, hosting controls, or a new 100-feed ingestion system. The current dashboard's limits still apply. Its existing K69-backed settings storage remains required; this does not migrate that storage or remove @Pikinavbot.

## Companion branch

News69 repository: `codex/poch69-admin-login`.

The companion adds an independent owner-login blueprint, static login page and optional startup file. The existing News69 pages, APIs, session checks and settings storage remain unchanged.

## Activation after review and deployment approval

1. Generate one new, random shared secret of at least 32 characters through a secure secret-management flow. Set `POCH_NEWS69_SECRET` to that same value on both services. Never put it in GitHub, chat, a URL or logs.
2. On News69, set `POCH_NEWS69_OWNER_ID` to the existing forwarding bot's `CONTROL_BOT_OWNER_ID`. Keep News69's existing admin bridge secret and other variables intact.
3. Confirm the forwarding service's existing CONTROL_BOT_TOKEN belongs to @poch69bot without printing it. No token change is required.
4. Deploy the companion News69 branch with Docker command `python serve_poch.py` (or the equivalent existing runtime start-command override).
5. Deploy this forwarding branch with Docker command `python serve_news69.py`. Keep a single worker. Do not start another copy of the forwarding service.
6. Verify health, then use `/news69` from the owner account. Verify non-owner rejection and the existing `/start` and `/start1` flows.

The configuration is optional: without the complete adapter configuration, the original bot receives every update unchanged. No live setup was performed in this task.

## Validation

12 focused offline tests passed across both repositories. Checks cover the owner/webhook gate, command forwarding with byte-for-byte body preservation, photo/callback pass-through, duplicate updates, failure redaction, one-use/expired login links, origin checks, rate limits, and missing configuration. Python compilation and login-script syntax checks passed. These are focused integration tests, not a claim that the full production suites or live accounts were exercised.

## Revert activation

Restore the original startup commands (`python serve_web.py` for the forwarding service and `python serve.py` for News69), redeploy, and remove the new shared secret. Existing settings and forwarding data are unaffected. News69 sessions are in memory and expire on restart, as before.
