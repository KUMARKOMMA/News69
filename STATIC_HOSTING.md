# Static hosting path (no Render)

This is an optional migration path for a public, read-only News69 edition. It does not replace the existing Render deployment. Keep this branch separate until the static edition has been reviewed and tested.

## Proposed free setup

- **Cloudflare Pages Free** serves the files over HTTPS and provides a `*.pages.dev` address. Cloudflare advertises its free Pages offering without a credit card.
- **GitHub Actions** runs a scheduled Python job to collect public RSS headlines and market snapshots, writes JSON files into the static site bundle, then publishes them to Pages.
- Visitors download the latest generated files. They do not run Flask, and the browser does not contact publishers directly.

## Feature changes

A static site can retain a read-only news page, publisher links, filters/search in the browser, attribution, and a generated-at timestamp. Market quotes can be snapshots updated by the scheduled job; they will not be live per visitor.

The current Flask routes, Telegram channel bridge, Telegram-backed seven-day history, owner control room, article-summary endpoint, refresh API, and authenticated scheduler endpoint cannot run on static hosting. They need a separate backend service or a redesign. Do not publish admin secrets or private bot data in static JSON.

## Before publishing

1. Confirm that the static edition may be public. A static site and its generated JSON are readable by anyone with the URL.
2. Create a separate Cloudflare Pages project connected to this GitHub repository and select the `static-hosting-prototype` branch. Do not change the existing Render service or its domain.
3. Build the static page and scheduled data-export workflow in this branch. Keep credentials out of the repository; use GitHub Actions secrets only for optional services that require them.
4. Check the public output for secrets, private settings, and unsupported article content. Publish short attributed headlines/excerpts and original publisher links under each source's terms.
5. Test the preview URL on desktop and mobile, verify scheduled refresh and failed-source behavior, and review the free-plan limits.
6. Only after those checks, decide whether to move the public domain. Keep Render available until the static version is confirmed.

## Important constraints

- GitHub scheduled workflows are best-effort and may start late. The visible data timestamp must show when the snapshot was generated.
- The scheduled workflow must be idempotent and must not commit credentials, full articles, Telegram posts, or admin configuration.
- Static data is public and cannot enforce owner-only access. Admin functions must stay on a protected backend.
- A free hosting plan and free workflow minutes are subject to provider quotas and terms, which can change.
