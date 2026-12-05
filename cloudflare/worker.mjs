import { collectNews } from "./.generated/functions/lib/news.mjs";
import { timingSafeEqual } from "node:crypto";
import { migrationStatus, stageMigrationPart, queueStagedMigration } from "./.generated/functions/lib/migration.mjs";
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

function migrationTokenMatches(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string" || expected.length < 32) return false;
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

const migrationImporterPage = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>News69 preview data import</title>
<style>body{margin:0;background:#10131b;color:#f2f4f8;font:16px system-ui,sans-serif}.wrap{max-width:740px;margin:8vh auto;padding:24px}.card{background:#1b202b;border:1px solid #3b4658;border-radius:16px;padding:28px}h1{margin-top:0}.note{color:#c2cad6;line-height:1.55}.field{display:block;width:100%;box-sizing:border-box;margin:8px 0 20px;padding:12px;border-radius:8px;background:#10131b;color:#fff;border:1px solid #586579}button{padding:12px 18px;border-radius:9px;background:#4b7d75;border:0;color:#fff;font-weight:700;cursor:pointer}button:disabled{opacity:.5;cursor:not-allowed}#status{min-height:1.5em;color:#b7f3df}</style></head>
<body><main class="wrap"><section class="card"><p class="note">News69 · Cloudflare preview only</p><h1>Import saved News69 data</h1><p class="note">Use the temporary access token you set in this Cloudflare preview. Select every numbered JSON part from the same export. This uploads records to the isolated Cloudflare preview database; delivery remains paused.</p>
<label for="token">Temporary preview token</label><input class="field" id="token" type="password" autocomplete="off" spellcheck="false">
<label for="files">All numbered export parts</label><input class="field" id="files" type="file" accept="application/json,.json" multiple>
<p id="review" class="note">No files selected.</p><button id="import" disabled>Import into Cloudflare preview</button><p id="status" role="status" aria-live="polite"></p></section></main>
<script>
'use strict';
const token=document.getElementById('token'),files=document.getElementById('files'),review=document.getElementById('review'),status=document.getElementById('status'),button=document.getElementById('import');
let parts=[];
function api(route,body){const headers={'X-News69-Migration-Token':token.value};const options={method:body?'POST':'GET',headers,cache:'no-store',credentials:'same-origin'};if(body){headers['Content-Type']='application/json';options.body=JSON.stringify(body);}return fetch('/admin/api/migration/'+route,options).then(async response=>{const value=await response.json().catch(()=>null);if(!response.ok)throw Error(value?.error?.message||value?.note||'Request failed (HTTP '+response.status+')');return value;});}
files.addEventListener('change',async()=>{parts=[];button.disabled=true;review.textContent='';const chosen=Array.from(files.files||[]);if(!chosen.length){review.textContent='No files selected.';return;}try{const parsed=await Promise.all(chosen.map(async file=>{if(file.size>3100000)throw Error('A file exceeds the safe 3.1 MB upload limit.');return JSON.parse(await file.text());}));const first=parsed[0];if(!first||first.format!=='news69-migration-part-v1'||!Number.isInteger(first.total_parts)||parsed.length!==first.total_parts||parsed.some(part=>part.format!=='news69-migration-part-v1'||part.export_id!==first.export_id||part.total_parts!==first.total_parts)||new Set(parsed.map(part=>part.part)).size!==first.total_parts)throw Error('Select every part from the same export.');parts=parsed.sort((a,b)=>a.part-b.part);for(let i=0;i<parts.length;i++)if(parts[i].part!==i+1)throw Error('A numbered part is missing.');review.textContent=parts.length+' parts verified and ready.';button.disabled=false;}catch(error){review.textContent=error.message;}});
button.addEventListener('click',async()=>{if(!token.value){status.textContent='Enter the temporary preview token.';return;}if(!parts.length||!window.confirm('Import all '+parts.length+' saved-data parts into the Cloudflare preview database?'))return;button.disabled=true;files.disabled=true;status.textContent='Checking Cloudflare preview…';try{const current=await api('status');if(current.complete){status.textContent='A migration is already recorded as complete. No data was changed.';return;}for(let i=0;i<parts.length;i++){status.textContent='Uploading part '+(i+1)+' of '+parts.length+'…';await api('stage',parts[i]);}status.textContent='All parts uploaded. Queuing background import…';const queued=await api('import-staged',{export_id:parts[0].export_id});status.textContent=queued.accepted?'Import queued. Waiting for the Cloudflare preview…':'Import queued. Checking status…';for(let i=0;i<120;i++){await new Promise(resolve=>setTimeout(resolve,3000));const progress=await api('status');if(progress.complete){status.textContent='Import completed in Cloudflare preview. Delivery remains paused. Remove NEWS69_MIGRATION_ACCESS_TOKEN from this Worker now.';token.value='';return;}if(progress.attempt?.status==='failed')throw Error(progress.attempt.error||'Migration failed; review the Cloudflare preview status.');}status.textContent='Import is still processing. Keep the token secret and check status again shortly.';}catch(error){status.textContent=error.message;button.disabled=false;files.disabled=false;}});
</script></body></html>`;

async function readMigrationBody(request, maxBytes) {
  const raw = await request.text();
  if (Buffer.byteLength(raw, "utf8") > maxBytes) throw Object.assign(new Error("Request body is too large"), { status: 413 });
  try { return JSON.parse(raw); }
  catch { throw Object.assign(new Error("Supply a JSON object"), { status: 400 }); }
}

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

    if (env.NEWS69_RUNTIME_CONTEXT === "preview" && env.NEWS69_WORKER_OWNS_API === "true" && (path === "/migration-import" || path === "/migration-import/")) {
      if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
      if (typeof env.NEWS69_MIGRATION_ACCESS_TOKEN !== "string" || env.NEWS69_MIGRATION_ACCESS_TOKEN.length < 32) {
        return new Response("Temporary importer is not enabled. Add a secret named NEWS69_MIGRATION_ACCESS_TOKEN to this preview Worker, then refresh.", { status: 503, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" } });
      }
      return new Response(migrationImporterPage, { headers: {
        "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store, private",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
        "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer"
      } });
    }

    const migrationApiPath = path.startsWith("/admin/api/") ? path.slice("/admin/api/".length) : "";
    const migrationApiRoutes = new Set(["migration/status", "migration/stage", "migration/import-staged"]);
    if (env.NEWS69_RUNTIME_CONTEXT === "preview" && env.NEWS69_WORKER_OWNS_API === "true" && migrationApiRoutes.has(migrationApiPath) && request.headers.has("X-News69-Migration-Token")) {
      if (!migrationTokenMatches(request.headers.get("X-News69-Migration-Token"), env.NEWS69_MIGRATION_ACCESS_TOKEN)) {
        if (env.PASSWORD_LIMIT && !(await env.PASSWORD_LIMIT.limit({ key: ip })).success) return new Response("Too many requests", { status: 429, headers: { "Retry-After": "60" } });
        return Response.json({ error: { message: "Temporary preview token is invalid or not configured" } }, { status: 401, headers: { "Cache-Control": "no-store" } });
      }
      const requestOrigin = request.headers.get("origin");
      if ((requestOrigin && requestOrigin !== new URL(request.url).origin) || (!requestOrigin && request.method !== "GET")) return Response.json({ error: { message: "Origin rejected" } }, { status: 403, headers: { "Cache-Control": "no-store" } });
      try {
        if (migrationApiPath === "migration/status" && request.method === "GET") return Response.json(await migrationStatus(), { headers: { "Cache-Control": "no-store" } });
        if (migrationApiPath === "migration/stage" && request.method === "POST") return Response.json(await stageMigrationPart(await readMigrationBody(request, 3_100_000)), { headers: { "Cache-Control": "no-store" } });
        if (migrationApiPath === "migration/import-staged" && request.method === "POST") {
          const body = await readMigrationBody(request, 1000);
          return Response.json(await queueStagedMigration(body.export_id, request), { headers: { "Cache-Control": "no-store" } });
        }
        return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
      } catch (error) {
        return Response.json({ error: { message: error?.status ? error.message : "Migration could not be completed" } }, { status: error?.status || 500, headers: { "Cache-Control": "no-store" } });
      }
    }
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
