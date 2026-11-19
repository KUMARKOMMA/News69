# News69 messenger — disposable live preview

This branch is a preview copy of main at 3a8e42e90f4cffc379fcac738f3cf85599a091a6. Do not merge its build configuration into main.

The original template, app and styles are reused. The preview build adds small share buttons and a Messenger panel to the generated output. Public news/market APIs are read-only proxies to news69.online. The preview functions directory excludes original admin, email and publishing functions. Analytics and indexing are disabled. No production secrets are sent to the public news API.

Messaging uses a dedicated Neon Free project/branch, separate from all production website storage. The pooled connection is stored only as the secret NEWS69_MESSENGER_PREVIEW_NEON_URL in Netlify's deploy-preview environment (Builds, Functions and Runtime, as supported for protected secrets on the existing plan). No production value is configured. Tables use the preview_m_ prefix. Users can create a preview-only username/password account or a temporary guest profile. Passwords are scrypt hashes; session tokens are opaque Secure/HttpOnly/SameSite cookies stored as hashes server-side. Changes require exact-origin and CSRF checks. Guest sign-out loses access; there is no email verification or password recovery. Use unique test passwords and avoid sensitive messages.

Chat requests require recipient acceptance. Only participants can read or send messages. Blocking works both ways, reports are stored privately, and sends have idempotency identifiers. There is no staffed moderation service. Messages are hidden after 30 days, with expired rows removed in bounded batches on later sends; physical deletion is activity-driven. This preview is not end-to-end encrypted.

Polling runs only while the panel is open and the page is visible. State refreshes use ETags to avoid resending unchanged messages. News data and preview traffic consume hosting usage; no paid plan upgrade is configured.

Setup: apply the committed SQL under preview/migrations to the dedicated Neon preview database using scripts/migrate_messenger_preview.mjs or the connected Neon migration tool. Migrations run only during deliberate setup, never in web requests. The migration journal prevents reapplying files or silently changing applied schema. No Netlify Database package or automatically detected migration directory remains.

Validation: node --test tests/js/messenger_preview.test.mjs; python scripts/build_messenger_preview.py; node --check public/static/js/app.js. Database tests use a local Postgres-compatible Netlify Database instance, never a hosted or production database.

Live preview database: Neon Free project `news69-messenger-preview`, database `news69_preview`, branch `messenger-preview`. Schema initialization completed from the committed migration; credential is stored only in the hosting provider, never in GitHub.
