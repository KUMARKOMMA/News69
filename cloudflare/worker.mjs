import { collectNews } from "./.generated/functions/lib/news.mjs";
import api from "./.generated/functions/api.mjs";
import { defaults, validateIntervals, scheduleStatus, enqueueDue } from "./schedules.mjs";
import { readJSON, writeJSON } from "./.generated/functions/lib/store.mjs";
import { mutateJSON } from "./.generated/functions/lib/atomic.mjs";
import { getQuotes, getWeekly } from "./.generated/functions/lib/market.mjs";
import { getEvents } from "./.generated/functions/lib/events.mjs";
import { publicTelegram } from "./.generated/functions/lib/telegram.mjs";
import admin from "./.generated/functions/admin.mjs";
import poch from "./.generated/functions/poch-login.mjs";
import password from "./.generated/functions/password-login.mjs";
import email from "./.generated/functions/email-public.mjs";
import { runBackground } from "./.generated/functions/data-refresh-background.mjs";
import { takeNextBackgroundJob } from "./.generated/functions/lib/background.mjs";
import enqueueTelegramImport from "./.generated/functions/lib/cron/telegram-import-schedule.mjs";
import enqueueDelivery from "./.generated/functions/lib/cron/delivery-schedule.mjs";

const publicSettingsUrl = "https://news69.online/.netlify/functions/api/site";
const usesNetlifySettings = env => env.NEWS69_TIMER_DEMO !== "true" && env.NEWS69_WORKER_OWNS_API !== "true";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = env.NEWS69_WORKER_OWNS_API === "true"
      ? url.pathname
        .replace(/^\/\.netlify\/functions\/api(?=\/|$)/, "/api")
        .replace(/^\/\.netlify\/functions\/email-public(?=\/|$)/, "/api/email")
      : url.pathname;
    if (path !== url.pathname) {
      url.pathname = path;
      request = new Request(url, request);
    }
    if (usesNetlifySettings(env) && path === "/api/site" && request.method === "GET") {
      const response = await fetch(publicSettingsUrl, { headers: { Accept: "application/json" }, cache: "no-store" });
      if (!response.ok) return response;
      const result = new Response(response.body, response);
      try {
        const config = await result.clone().json();
        const revision = config.schedule_revision;
        if (Number.isSafeInteger(revision) && revision >= 0) {
          const values = validateIntervals(config.settings.collection_intervals || defaults);
          const key = "snapshot:interval-config";
          const current = await readJSON(key, null);
          if (!current || current.revision < revision) {
            await mutateJSON(key, { revision: -1 }, record => {
              if (record.revision < revision) Object.assign(record, { revision, values });
            });
          }
          result.headers.set("X-News69-Schedule-Revision", String(revision));
        }
      } catch (error) { console.error("Schedule sync failed", error.name); }
      return result;
    }
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    if (path === "/api/preview/run" && env.NEWS69_TIMER_DEMO === "true" && request.method === "POST") {
      if (request.headers.get("origin") !== new URL(request.url).origin) return new Response("Origin rejected", { status: 403 });
      await this.scheduled({ scheduledTime: Date.now() }, env);
      return Response.json(await scheduleStatus());
    }
    if (path === "/api/schedule" && request.method === "GET") {
      return Response.json(await scheduleStatus());
    }
    // This endpoint is compiled into an isolated demonstration Worker only.
    if (path === "/api/preview/schedule" && env.NEWS69_TIMER_DEMO === "true") {
      if (request.method === "POST") {
        if (request.headers.get("origin") !== new URL(request.url).origin) return new Response("Origin rejected", { status: 403 });
        try {
          const body = await request.json();
          const values = validateIntervals(body);
          await mutateJSON("admin:state", {}, state => {
            state.settings = { ...state.settings, collection_intervals: values };
          });
        } catch (error) { return Response.json({ error: { message: error.message } }, { status: 400 }); }
      } else if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
      return Response.json(await scheduleStatus());
    }

    let handler, limiter;

    if (path === "/admin/api/password-session") {
      handler = password;
      limiter = env.PASSWORD_LIMIT;
    } else if (path === "/admin/poch/tickets" || path === "/admin/poch/session") {
      handler = poch;
      limiter = env.POCH_LIMIT;
    } else if (path.startsWith("/admin/api/")) {
      handler = admin;
    } else if (path.startsWith("/api/email/")) {
      handler = email;
      limiter = env.EMAIL_LIMIT;
    } else if (path.startsWith("/api/")) {
      handler = api;
    } else {
      if (!["GET", "HEAD"].includes(request.method) || path.startsWith("/api/") || path.startsWith("/admin/api/")) {
        return new Response("Not found", { status: 404 });
      }
      const staticOrigin = env.NEWS69_STATIC_ORIGIN;
      if (!staticOrigin) return new Response("Not found", { status: 404 });
      const assetUrl = new URL(path + url.search, staticOrigin);
      const upstream = await fetch(new Request(assetUrl, request));
      if ((path === "/admin" || path === "/admin/") && upstream.ok && (upstream.headers.get("content-type") || "").includes("text/html")) {
        const html = (await upstream.text()).replace('<button type="button" class="btn" id="migration-export">Download sectional News69 export</button>',
          '<p class="note">Download the sectional export from the Netlify admin preview, then choose all parts here to import them into Cloudflare.</p>');
        const headers = new Headers(upstream.headers);
        headers.delete("content-length");
        return new Response(html, { status: upstream.status, statusText: upstream.statusText, headers });
      }
      return upstream;
    }

    if (limiter && !(await limiter.limit({ key: ip })).success) {
      return new Response("Too many requests", { status: 429, headers: { "Retry-After": "60" } });
    }

    // Existing public routes can keep serving their prior source during the first cron cycle.
    let snapshotsReady = true;
    if (usesNetlifySettings(env) && path === "/api/quotes") {
      const saved = await Promise.all(["markets", "assets"].map(tab => readJSON("market:quotes:" + tab, null)));
      snapshotsReady = saved.every(snapshot => snapshot?.updated_at);
    } else if (usesNetlifySettings(env) && ["/api/telegram", "/api/telegram/version"].includes(path)) {
      snapshotsReady = Boolean(await readJSON("telegram:public-snapshot", null));
    }
    return handler(request, { ip, publicSettingsUrl: usesNetlifySettings(env) ? publicSettingsUrl : undefined, scheduledSnapshotsOnly: snapshotsReady, scheduler: "Cloudflare Cron Triggers", storage: "Cloudflare D1" });
  },

  async scheduled(controller, env) {
    const request = new Request("https://news69-timers-preview.invalid/");
    await enqueueDue(request, controller.scheduledTime);
    if (env.NEWS69_WORKER_OWNS_API === "true" && Math.floor(controller.scheduledTime / 60_000) % 5 === 0) {
      const results = await Promise.allSettled([enqueueTelegramImport(request), enqueueDelivery(request)]);
      for (const result of results) {
        if (result.status === "rejected" || !result.value.ok) {
          console.error("Could not dispatch a private scheduled job");
        }
      }
    }
    for (let count = 0; count < 2; count++) {
      const job = await takeNextBackgroundJob();
      if (!job) break;
      const name = job.jobs[0];
      if (typeof name !== "string" || !Object.hasOwn(defaults, name)) {
        try { await runBackground(job); }
        catch { /* The background handler records its own failure. */ }
        finally { if (job.activeKey) await writeJSON(job.activeKey, { expires_at: 0, jobs: [] }); }
        continue;
      }
      const key = "snapshot:schedule:" + name;
      const state = await readJSON(key, {});
      await writeJSON(key, { ...state, status: "running", started_at: new Date().toISOString() });
      const startedAt = new Date().toISOString();
      try {
        let result;
        if (name === "markets" || name === "commodities") result = await getQuotes(name === "markets" ? "markets" : "assets");
        else if (name === "telegram") {
          result = await publicTelegram();
          if (result.status === "ok") await writeJSON("telegram:public-snapshot", result);
        } else if (name === "events") result = await getEvents(true);
        else if (name === "weekly") result = await getWeekly();
        else {
          if (env.NEWS69_WORKER_OWNS_API === "true") {
            await writeJSON("jobs:news-refresh", { status: "running", started_at: startedAt, last_attempt_at: startedAt });
          }
          result = await collectNews();
          if (env.NEWS69_WORKER_OWNS_API === "true") {
            await writeJSON("jobs:news-refresh", {
              status: result.status,
              started_at: startedAt,
              last_attempt_at: startedAt,
              finished_at: new Date().toISOString(),
              updated_at: result.updated_at,
              stories: result.items.length,
              sources: result.sources.length,
            });
          }
        }
        const available = result?.status === "ok" || result?.status === "degraded" && (result.sources?.some(source => source.status === "ok") || result.quotes?.some(quote => quote.status === "ok"));
        await writeJSON(key, { ...state, status: available ? result.status : "failed",
          finished_at: new Date().toISOString(), last_success_at: available ? new Date().toISOString() : state.last_success_at || null });
      } catch (error) {
        if (name === "news" && env.NEWS69_WORKER_OWNS_API === "true") {
          await writeJSON("jobs:news-refresh", { status: "failed", started_at: startedAt, last_attempt_at: startedAt, finished_at: new Date().toISOString(), error: error?.name || "Error" });
        }
        await writeJSON(key, { ...state, status: "failed", finished_at: new Date().toISOString(),
          error: "Provider refresh failed. Previous saved data is retained." });
      } finally {
        if (job.activeKey) await writeJSON(job.activeKey, { expires_at: 0, jobs: [] });
      }
    }
  }
};
