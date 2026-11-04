# Telegram post-source switching dependency

The website now offers an owner-only Change post source panel and a CSRF-protected public-channel test. Saving is disabled because the deployed bot bridge does not support source changes. No channel, post or timer is changed by a test.

Coordinate these changes in the bot project (`telegram-bot-multi-user`, under `k69-telegram-bot/`):

- `app/news69_admin.py`: add an authenticated source action/capability to the existing `/bridge/news69/telegram` contract, validate the channel and bot permissions, and record source changes durably with revision checks.
- `app/channel_feed.py`: replace fixed-channel intake with the saved source; namespace post IDs by channel so switching channels cannot collide with retained copies, review records, deletions or timers. Preserve each existing copy's expiry and provenance.
- Expose the selected channel and a `can_change_source` capability in the authenticated state. Include per-post source/channel identity in the public feed.

Then update website `services/telegram.py` and `static/js/app.js` (currently expecting and labelling `news69k`) to read that channel metadata, preserve moderation/expiry verification and correctly show mixed retained copies. Wire Save to the new action only after capability verification. The bot's current bridge accepts rules, retention, pause, delete, expiry, approve and reject actions; it rejects source changes.

Owner sessions, origin checks, CSRF, authenticated bridge calls and public moderation separation must remain intact.
