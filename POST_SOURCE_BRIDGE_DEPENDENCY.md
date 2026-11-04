# Telegram source switching release order

Implemented in coordinated bot and News69 review branches. Deploy the bot bridge update first, then the website update. The website disables Save when the bridge does not advertise `source.can_change`.

The authenticated `/bridge/news69/telegram` state now includes `source` (channel, chat_id, revision, can_change and audit). POST actions `source_test` and `source` verify the public channel, protected-content setting and bot administrator membership. Source saves require the current source revision and persist in the existing store under `news69:telegram:source:v1`.

Original news69k IDs remain numeric for backward compatibility. Other channels use `channel:message_id`. Existing copies, pending reviews, tombstones, moderation rules, pause state and expiry times are retained. Duplicate detection is scoped to each channel. The public feed includes per-copy source identity; the website renders each copy’s original channel.

Only future updates from the saved channel are imported. This change does not fetch Telegram history, add bot permissions, send messages or modify original Telegram posts. Add the existing bot as administrator of the intended public channel before saving it.

Owner sessions, origin checks, CSRF and authenticated bridge requests remain required. No source is changed just by deploying this code; the default stays @news69k until the owner saves another channel.
