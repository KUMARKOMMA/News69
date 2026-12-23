import { timingSafeEqual as timingSafeEqualRefresh } from "node:crypto";
import { collectNews } from "./.generated/functions/lib/news.mjs";
import api from "./.generated/functions/api.mjs";
import { boundary, collectionAllowed, collectionSettings, defaults, intervals, validateIntervals, scheduleStatus, enqueueDue } from "./schedules.mjs";
import { conditionalJSON, readJSON, versionedJSON, writeJSON } from "./.generated/functions/lib/store.mjs";
import { lease, mutateJSON } from "./.generated/functions/lib/atomic.mjs";
import { getQuotes, getWeekly } from "./.generated/functions/lib/market.mjs";
import { getEvents } from "./.generated/functions/lib/events.mjs";
import { managedTelegramSnapshot, syncPublicTelegramImports } from "./.generated/functions/lib/telegram.mjs";
import admin from "./.generated/functions/admin.mjs";
import poch from "./.generated/functions/poch-login.mjs";
import password from "./.generated/functions/password-login.mjs";
import email from "./.generated/functions/email-public.mjs";
import { runEmail } from "./.generated/functions/lib/email.mjs";
import { runPublishing } from "./.generated/functions/lib/publishing.mjs";
import { runBackground } from "./.generated/functions/data-refresh-background.mjs";
import { releaseBackgroundJob, takeNextBackgroundJob } from "./.generated/functions/lib/background.mjs";

import { adminLinks } from "./admin-links.mjs";
import { adminPasskeyStore } from "./admin-passkeys.mjs";

const isProduction = env => env.NEWS69_TIMER_DEMO !== "true";

async function refreshTelegramImports() {
  const release = await lease("telegram:sync-lease", 120);
  if (!release) return { snapshot: await managedTelegramSnapshot() };
  try {
    const sync = await syncPublicTelegramImports();
    const snapshot = await managedTelegramSnapshot();
    await writeJSON("telegram:sync-status", { ...sync, status: "ok" });
    await writeJSON("telegram:public-snapshot", snapshot);
    return { sync, snapshot };
  } catch (error) {
    await writeJSON("telegram:sync-status", { status: "unavailable", checked_at: new Date().toISOString() });
    throw error;
  } finally {
    await release();
  }
}

async function manualTelegramRefresh(request, env) {
  const token = env.NEWS69_ADMIN_BRIDGE_SECRET || "";
  const supplied = Buffer.from(request.headers.get("authorization") || "");
  const expected = Buffer.from("Bearer " + token);
  const headers = { "Cache-Control": "no-store" };
  if (token.length < 32 || supplied.length !== expected.length || !timingSafeEqualRefresh(supplied, expected)) {
    return Response.json({ error: { message: "Unauthorized" } }, { status: 401, headers });
  }

  const access = (await readJSON("admin:state", {})).settings?.tab_access;
  if (access?.global === true || access?.tabs?.telegram === false) {
    return Response.json({ error: { message: "The X tab is temporarily locked." } }, { status: 423, headers });
  }
  if ((await readJSON("telegram:manual-refresh", {})).until > Date.now() ||
      !(await lease("telegram:manual-refresh", 45))) {
    return Response.json({ status: "recent" }, { headers });
  }
  try {
    const { sync } = await refreshTelegramImports();
    const status = !sync ? "busy" : sync.paused ? "paused" : "ok";
    return Response.json({ status, imported: sync?.imported ?? 0 }, { headers });
  } catch {
    return Response.json({ error: { message: "Could not import posts right now. Try again shortly." } },
      { status: 503, headers });
  }
}

async function refreshScheduledTelegram(time, settings) {
  if (!collectionAllowed("telegram", settings)) return;
  const key = "snapshot:schedule:telegram";
  const due = boundary(time, intervals(settings).telegram);
  const started = new Date().toISOString();
  const canRun = state => {
    if (state.boundary > due) return false;
    if (state.status === "running" && Date.parse(state.started_at) > Date.now() - 120000) return false;
    return state.boundary !== due || !["ok", "degraded"].includes(state.status);
  };
  if (!canRun(await readJSON(key, {}))) return;
  const claimed = await mutateJSON(key, {}, state => {
    if (!canRun(state)) return false;
    Object.assign(state, { boundary: due, status: "running", started_at: started });
    delete state.queued_at;
    delete state.finished_at;
    delete state.error;
    return true;
  });
  if (!claimed) return;

  let status = "failed";
  let error = "Telegram import already running. The next cron tick will retry.";
  try {
    const { sync } = await refreshTelegramImports();
    if (sync) status = "ok";
  } catch {
    error = "Telegram import failed. Saved posts are retained.";
  }
  await mutateJSON(key, {}, state => {
    if (state.boundary !== due || state.started_at !== started) return false;
    const finished = new Date().toISOString();
    Object.assign(state, { status, finished_at: finished });
    if (status === "ok") state.last_success_at = finished;
    else state.error = error;
    return true;
  });
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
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

    if (path === "/api/telegram/refresh" && request.method === "POST" && isProduction(env)) {
      return manualTelegramRefresh(request, env);
    }

    if (path === "/admin/api/links") {
      return adminLinks(request, env, { versionedJSON, conditionalJSON });
    }

    if (path === "/admin/api/passkey-store") {
      return adminPasskeyStore(request, env, { versionedJSON, conditionalJSON });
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
      return new Response("Not found", { status: 404 });
    }

    if (limiter && !(await limiter.limit({ key: ip })).success) {
      return new Response("Too many requests", { status: 429, headers: { "Retry-After": "60" } });
    }

    // Only cron and authenticated owner actions may contact a provider, even on a cold start.
    return handler(request, {
      ip, scheduledSnapshotsOnly: true, scheduleStatus, scheduler: "Cloudflare Cron Triggers", storage: "Cloudflare D1",
      articleSummaryOrigin: isProduction(env) ? "https://news69-kumar2.onrender.com" : undefined
    });
  },

  async scheduled(controller, env, context) {
    const production = isProduction(env);
    const minute = Math.floor(controller.scheduledTime / 60_000);
    const minuteSchedule = production && controller.cron === "* * * * *";
    const notBefore = Date.parse(env.NEWS69_TELEGRAM_CRON_FROM);
    const canPublish = production && Number.isFinite(notBefore) && notBefore > 0 &&
      notBefore <= controller.scheduledTime && new Date(notBefore).toISOString() === env.NEWS69_TELEGRAM_CRON_FROM;
    // Spread a five-dataset burst over the existing five cron slots. Never
    // start a second expensive collection on the same tick as news.
    const started = Date.now();
    if (minuteSchedule && minute % 5 !== 0) {
      if (canPublish) {
        try {
          await runPublishing({ notBefore, bulkMinute: minute, maxPosts: 3 });
        } catch (error) {
          console.error("Scheduled publishing interrupted", error?.name || "Error");
        }
      }
      // A slow provider must leave time to persist results. Deferred work
      // stays on the existing durable queue for the next available tick.
      if (Date.now() - started < 25_000) await drainQueue(production, 1);
      return;
    }
    const settings = await collectionSettings().catch(error => {
      console.error("Scheduled collection settings unavailable", error?.name || "Error");
      return null;
    });
    if (production && settings) {
      const work = refreshScheduledTelegram(controller.scheduledTime, settings).catch(error => {
        console.error("Scheduled X import failed", error?.name || "Error");
      });
      if (context) context.waitUntil(work);
      else await work;
    }
    const request = new Request("https://news69-timers-preview.invalid/");
    if (isProduction(env)) {
      try {
        await runEmail();
      } catch (error) {
        console.error("Scheduled News69 email processing failed", error?.name || "Error");
      }
      if (canPublish) {
        try {
          await runPublishing({ notBefore, skipBulk: minuteSchedule });
        } catch (error) {
          console.error("Scheduled News69 Telegram publishing failed", error?.name || "Error");
        }
      }
    }
    if (!settings) return;
    await enqueueDue(request, controller.scheduledTime, production, settings);
    await drainQueue(production, minuteSchedule ? 1 : 2);
  }
};

async function drainQueue(production, limit) {
    for (let count = 0; count < limit; count++) {
      const job = await takeNextBackgroundJob();
      if (!job) break;
      const name = job.jobs[0];
      const began = Date.now();
      try {
        const scheduled = typeof name === "string" && Object.hasOwn(defaults, name);
        // Locks may have changed after this job was queued.
        if (scheduled || name === "telegram-import" || name === "quotes") {
          const current = await collectionSettings();
          if (name === "quotes") {
            const allowed = ["markets", "commodities"].filter(tab => collectionAllowed(tab, current));
            if (!allowed.length) continue;
            if (allowed.length === 1) {
              await getQuotes(allowed[0] === "markets" ? "markets" : "assets");
              continue;
            }
          } else if (!collectionAllowed(name, current)) continue;
        }
        if (production && name === "telegram") continue;
        if (!scheduled) {
          try { await runBackground(job); }
          catch { /* The background handler records its own failure. */ }
          continue;
        }
        const key = "snapshot:schedule:" + name;
        const started = new Date().toISOString();
        const run = await mutateJSON(key, {}, state => {
          if (state.status !== "queued") return null;
          Object.assign(state, { status: "running", started_at: started });
          return { boundary: state.boundary, queued_at: state.queued_at };
        });
        if (!run) continue;

        let status = "failed";
        try {
          let result;
          if (name === "markets" || name === "commodities") result = await getQuotes(name === "markets" ? "markets" : "assets");
          else if (name === "telegram") ({ snapshot: result } = await refreshTelegramImports());
          else if (name === "events") result = await getEvents(true);
          else if (name === "weekly") result = await getWeekly();
          else result = await collectNews();
          if (result?.status === "ok" || result?.status === "degraded" &&
              (result.sources?.some(source => source.status === "ok") || result.quotes?.some(quote => quote.status === "ok"))) {
            status = result.status;
          }
        } catch (error) {
          console.error("Scheduled snapshot refresh failed", name, error?.name || "Error");
        }

        await mutateJSON(key, {}, state => {
          if (state.boundary !== run.boundary || state.queued_at !== run.queued_at || state.started_at !== started) return false;
          const finished = new Date().toISOString();
          Object.assign(state, { status, finished_at: finished });
          if (status === "failed") state.error = "Provider refresh failed. Previous saved data is retained.";
          else state.last_success_at = finished;
          return true;
        });
      } finally {
        await releaseBackgroundJob(job);
        const elapsed = Date.now() - began;
        if (elapsed > 10_000) console.warn("Slow collection", Object.hasOwn(defaults, name) ? name : "background", elapsed);
      }
    }
}
