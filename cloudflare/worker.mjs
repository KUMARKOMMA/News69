import { collectNews } from "./.generated/functions/lib/news.mjs";
import api from "./.generated/functions/api.mjs";
import { defaults, validateIntervals, scheduleStatus, enqueueDue } from "./schedules.mjs";
import { readJSON, writeJSON } from "./.generated/functions/lib/store.mjs";
import { mutateJSON } from "./.generated/functions/lib/atomic.mjs";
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

const isProduction = env => env.NEWS69_TIMER_DEMO !== "true";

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

    // Existing public routes can keep serving their prior source during the first cron cycle.
    let snapshotsReady = true;
    if (isProduction(env) && path === "/api/quotes") {
      const saved = await Promise.all(["markets", "assets"].map(tab => readJSON("market:quotes:" + tab, null)));
      snapshotsReady = saved.every(snapshot => snapshot?.updated_at);
    } else if (isProduction(env) && ["/api/telegram", "/api/telegram/version"].includes(path)) {
      snapshotsReady = Boolean(await readJSON("telegram:public-snapshot", null));
    }
    return handler(request, {
      ip, scheduledSnapshotsOnly: snapshotsReady, scheduler: "Cloudflare Cron Triggers", storage: "Cloudflare D1",
      articleSummaryOrigin: isProduction(env) ? "https://news69-kumar2.onrender.com" : undefined
    });
  },

  async scheduled(controller, env) {
    const request = new Request("https://news69-timers-preview.invalid/");
    if (isProduction(env)) {
      try {
        await runEmail();
      } catch (error) {
        console.error("Scheduled News69 email processing failed", error?.name || "Error");
      }
      const cutoff = env.NEWS69_TELEGRAM_CRON_FROM;
      const notBefore = Date.parse(cutoff);
      if (Number.isFinite(notBefore) && notBefore > 0 && notBefore <= controller.scheduledTime &&
          new Date(notBefore).toISOString() === cutoff) {
        try {
          await runPublishing({ notBefore });
        } catch (error) {
          console.error("Scheduled News69 Telegram publishing failed", error?.name || "Error");
        }
      }
    }
    await enqueueDue(request, controller.scheduledTime);
    for (let count = 0; count < 2; count++) {
      const job = await takeNextBackgroundJob();
      if (!job) break;
      const name = job.jobs[0];
      if (typeof name !== "string" || !Object.hasOwn(defaults, name)) {
        try { await runBackground(job); }
        catch { /* The background handler records its own failure. */ }
        finally { await releaseBackgroundJob(job); }
        continue;
      }
      const key = "snapshot:schedule:" + name;
      const state = await readJSON(key, {});
      await writeJSON(key, { ...state, status: "running", started_at: new Date().toISOString() });
      try {
        let result;
        if (name === "markets" || name === "commodities") result = await getQuotes(name === "markets" ? "markets" : "assets");
        else if (name === "telegram") {
          try {
            const sync = await syncPublicTelegramImports();
            await writeJSON("telegram:sync-status", { ...sync, status: "ok" });
            result = await managedTelegramSnapshot();
            await writeJSON("telegram:public-snapshot", result);
          } catch (error) {
            await writeJSON("telegram:sync-status", { status: "unavailable", checked_at: new Date().toISOString() });
            throw error;
          }
        } else if (name === "events") result = await getEvents(true);
        else if (name === "weekly") result = await getWeekly();
        else {
          result = await collectNews();
        }
        const available = result?.status === "ok" || result?.status === "degraded" && (result.sources?.some(source => source.status === "ok") || result.quotes?.some(quote => quote.status === "ok"));
        await writeJSON(key, { ...state, status: available ? result.status : "failed",
          finished_at: new Date().toISOString(), last_success_at: available ? new Date().toISOString() : state.last_success_at || null });
      } catch (error) {
        await writeJSON(key, { ...state, status: "failed", finished_at: new Date().toISOString(),
          error: "Provider refresh failed. Previous saved data is retained." });
      } finally {
        await releaseBackgroundJob(job);
      }
    }
  }
};
