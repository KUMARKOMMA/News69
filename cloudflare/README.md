# News69 Worker preview

Run `npm ci` in the repository root. From `cloudflare/`, run `node prepare.mjs`, then `npx wrangler@4 dev`. Use `/api/site` to check the JSON API. Wrangler simulates the preview bucket and queue locally.

For a hosted preview create the R2 bucket and both queues named in wrangler.toml in the target Cloudflare account. Set the preview owner login secrets using Wrangler secrets. Use preview-only credentials. Run `npx wrangler@4 deploy` from this directory. Keep public HTML on Netlify. For a same-origin site preview route /api/*, /admin/api/* and /admin/poch/* to the Worker, retaining the visitor's origin for owner session checks. The default workers.dev endpoint is API-only.

The Worker builds from the same route and job modules as the Netlify deployment. R2 stores the existing JSON documents using conditional writes for owner sessions, publishing and job leases. Queue consumers run refreshes outside browser requests. Custom feeds and redirects require their exact trusted HTTPS host in NEWS69_FEED_HOSTS. The delivery job uses the existing admin-selected digest slots, timezone and delay. Preview delivery starts paused.

Before production, copy the private news69-primary records into a separate production bucket using their original keys and JSON, including subscribers, consent, suppression lists, settings, history, publication receipts and tab locks. Pause writers during the final copy and compare keys and contents. Confirm feed freshness, owner sign-in, tab locks, subscription flows, queue failures and per-invocation limits on the preview. Switch all same-origin API routes and external job callers, disable the old schedules and enable delivery on exactly one backend. Reconcile new writes and delivery receipts before reverting routing.
