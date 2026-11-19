# News69 messenger — disposable live preview

This branch is a preview copy of main at 3a8e42e90f4cffc379fcac738f3cf85599a091a6. Do not merge its build configuration into main.

The original template, app and styles are reused. The preview build adds small share buttons and a Messenger panel to the generated output. Public news/market APIs are read-only proxies to news69.online. The preview functions directory excludes original admin, email and publishing functions. Analytics and indexing are disabled. No production secrets are sent to the public news API.

Messaging uses Netlify Database's isolated deploy-preview database branch. Tables use the preview_m_ prefix. Users can create a preview-only username/password account or a temporary guest profile. Passwords are scrypt hashes; session tokens are opaque Secure/HttpOnly/SameSite cookies stored as hashes server-side. Changes require exact-origin and CSRF checks. Guest sign-out loses access; there is no email verification or password recovery. Use unique test passwords and avoid sensitive messages.

Chat requests require recipient acceptance. Only participants can read or send messages. Blocking works both ways, reports are stored privately, and sends have idempotency identifiers. There is no staffed moderation service. Messages are hidden after 30 days, with expired rows removed in bounded batches on later sends; physical deletion is activity-driven. This preview is not end-to-end encrypted.

Polling runs only while the panel is open and the page is visible. State refreshes use ETags to avoid resending unchanged messages. News data and preview traffic consume hosting usage; no paid plan upgrade is configured.

Validation: node --test tests/js/messenger_preview.test.mjs; python scripts/build_messenger_preview.py; node --check public/static/js/app.js. Database tests use a local Postgres-compatible Netlify Database instance, never a hosted or production database.
