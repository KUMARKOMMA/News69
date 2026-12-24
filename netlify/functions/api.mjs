import { queueMigration } from "./lib/migration.mjs";
import { createHash } from "node:crypto";
import { weeklySnapshotKey } from "./lib/weekly-key.mjs";
import { SECTOR_RULES } from "./lib/sectors.mjs";
import { readJSON, writeJSON, jsonResponse } from "./lib/store.mjs";
import { DEFAULT_SETTINGS } from "./lib/feeds.mjs";
import { getNews, getHistory, readerSnapshot } from "./lib/news.mjs";
import { publicTelegram, managedTelegramSnapshot, adminTelegramState, saveTelegramState } from "./lib/telegram.mjs";
import { triggerBackground } from "./lib/background.mjs";
import { buildDailySummary, summaryDay } from "./lib/summary.mjs";

const site = async () => ({ ...DEFAULT_SETTINGS, ...(await readJSON("admin:state", null))?.settings });
const responseError = (message, status = 400) => jsonResponse({ error: { message } }, status);
const TAB_KEYS=["news","markets","assets","horizon","weekly","telegram"];
async function publicTabAccess(context){
 let settings;
 if (context?.publicSettingsUrl) {
   const response = await fetch(context.publicSettingsUrl, { redirect: "follow" });
   if (!response.ok) throw new Error("Production settings unavailable");
   settings = (await response.json()).settings;
   if (!settings || typeof settings.tab_access?.global !== "boolean" || !settings.tab_access.tabs) {
     throw new Error("Production tab controls unavailable");
   }
 } else {
   settings = await site();
 }
 const access=settings.tab_access||{};
 return {global:access.global===true,tabs:Object.fromEntries(TAB_KEYS.map(key=>[key,access.tabs?.[key]!==false]))};
}
function accessForPath(path,url){
 if(/^news\/[^/]+\/summary$/.test(path))return [url.searchParams.get("section")==="weekly"?"weekly":"news"];
 if(path==="news"||path==="news/snapshot"||path==="news/version"||path==="news/history"||path==="summary")return ["news"];
 if(path==="quotes") {
  const tab=url.searchParams.get("tab");
  return tab==="markets"?["markets"]:tab==="assets"?["assets"]:["markets","assets"];
 }
 if(path==="events")return ["horizon"];
 if(path==="market-data/version")return ["horizon","markets","assets"];
 if(path==="weekly")return ["weekly"];
 if(path==="telegram"||path==="telegram/version")return ["telegram"];
 return [];
}

function snapshot(request,body,status=200) {
  const etag='"'+createHash("sha256").update(new URL(request.url).pathname+new URL(request.url).search+JSON.stringify(body)).digest("hex")+'"';
  const headers={ETag:etag,"Cache-Control":"no-cache"};
  if(body.cache?.updated_at)headers["X-Snapshot-Version"]=String(body.cache.updated_at);
  if(body.updated_at)headers["X-Updated-At"]=String(body.updated_at);
  if(body.cron_completed_at)headers["X-Scheduled-At"]=String(body.cron_completed_at);
  if(status===200&&!body.refreshing&&request.headers.get("if-none-match")===etag)return new Response(null,{status:304,headers});
  return jsonResponse(body,status,headers);
}
const cached=value=>({...value,cache:{...(value.cache||{}),updated_at:value.updated_at||null}});

async function importLegacyState(request) {
  const secret=process.env.NEWS69_BOT_BRIDGE_SECRET||"";
  if(secret.length<32||request.headers.get("authorization")!==`Bearer ${secret}`)return responseError("Unauthorized",401);
  const raw=await request.text();if(Buffer.byteLength(raw)>4500000)return responseError("Migration payload exceeds 4.5 MB",413);
  let data;try{data=JSON.parse(raw);}catch{return responseError("Supply a valid migration export",400);}
  return jsonResponse(await queueMigration(request,data),202);
}

export default async (request, context) => {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/\.netlify\/functions\/api\/?/, "").replace(/^\/api\/?/, "");
  const method = request.method.toUpperCase();
  try {
    let access;
    if(method==="GET"){
      const required=accessForPath(path,url);
      if(required.length){
        access=await publicTabAccess(context);
        const allowed=!access.global&&required.some(key=>access.tabs[key]);
        if(!allowed)return responseError("This News69 tab is temporarily locked by the owner.",423);
      }
    }
    if (method === "GET" && path === "news/snapshot") {
      const data = readerSnapshot(await readJSON("news:current", null));
      return jsonResponse(data || { error: { message: "News snapshot unavailable" } }, data ? 200 : 503);
    }
    if (method === "GET" && path === "news") {
      const regions = new Set(["All", "US", "Europe", "Asia", "India", "Macro"]);
      const region = url.searchParams.get("region") || "All";
      const query = url.searchParams.get("q") || "";
      const sector = url.searchParams.get("sector") || "All";
      if (sector !== "All" && !Object.hasOwn(SECTOR_RULES, sector)) return responseError("Invalid sector");
      const source = url.searchParams.get("source") || "all";
      const limit = Number(url.searchParams.get("limit") || 60);
      if (!regions.has(region)) return responseError("region must be All, US, Europe, Asia, India, or Macro");
      if (query.length > 120) return responseError("q must be at most 120 characters");
      if (!Number.isInteger(limit) || limit < 1 || limit > 10000) return responseError("limit must be an integer from 1 to 10000");
      const offset = Number(url.searchParams.get("offset") ?? 0);
      if (!Number.isSafeInteger(offset) || offset < 0) return responseError("offset must be a non-negative integer");
      const locate = url.searchParams.get("locate") || "";
      if (locate && !/^[a-zA-Z0-9_-]{1,80}$/.test(locate)) return responseError("Invalid story ID");
      const current = await readJSON("news:current", null);
      const needsRefresh = url.searchParams.get("refresh") === "1" || !current || Date.now() - Date.parse(current.updated_at || 0) > 300_000;
      const queued = needsRefresh && !context?.scheduledSnapshotsOnly ? await triggerBackground(request, ["news"]) : false;
      const data = await getNews({ region, sector, query, source, limit, offset, locate, noRefresh: true });
      if (!current && queued) { data.status = "pending"; data.note = "Loading headlines from the configured RSS sources…"; }
      data.refreshing = needsRefresh && queued;
      const job = await readJSON("jobs:news-refresh", null);
      data.cron_completed_at = job?.finished_at || data.updated_at;
      data.cache = { updated_at: data.last_attempt_at || data.updated_at };
      return snapshot(request,data, data.status === "unavailable" ? 503 : 200);
    }
    if (method === "GET" && path === "news/version") {
      const data = await readJSON("news:current", null);
      const job = await readJSON("jobs:news-refresh", null);
      const settings = await site();
      const timing = await context?.scheduleStatus?.(Date.now(), ['news']);
      const schedule = timing?.datasets.news || {
        status: job?.status || 'waiting', last_success_at: job?.finished_at || data?.updated_at || null,
        next_scheduled_at: new Date((Math.floor(Date.now() / 300000) + 1) * 300000).toISOString(),
        interval_seconds: 300
      };
      return jsonResponse({ version:data?.last_attempt_at || data?.updated_at || null,
        photos_enabled:settings.rss_images_enabled !== false, news_alerts_enabled:settings.news_alerts_enabled !== false,
        tab_themes_enabled:settings.tab_themes_enabled !== false,
        schedule:{...schedule, timezone:'Asia/Kolkata', server_time:timing?.server_time || new Date().toISOString()} });
    }
    if (method === "GET" && path === "news/history") {
      if (url.searchParams.has("story") && !/^[a-zA-Z0-9_-]{1,80}$/.test(url.searchParams.get("story"))) return responseError("Invalid story ID");
      for (const [key, value] of url.searchParams) if (value.length > 150) return responseError("Archive filter is too long");
      return jsonResponse(await getHistory(url.searchParams));
    }
    if (method === "GET" && path === "site") {
      const saved = await readJSON("admin:state", null);
      return jsonResponse({ schedule_revision: saved?.revision ?? 0, sources: (saved?.sources || (await import("./lib/feeds.mjs")).DEFAULT_SOURCES).map(({id,name,region,enabled,tab})=>({id,name,region,enabled,tab})), settings: { ...DEFAULT_SETTINGS, ...saved?.settings }, policies: saved?.policies || {}, ai_available: process.env.ARTICLE_AI_ENABLED === "true" && Boolean(process.env.GEMINI_API_KEY) }, 200, {"X-News69-Schedule-Revision":String(saved?.revision ?? 0)});
    }
    if (method === "GET" && path === "quotes") {
      const requestedTab = url.searchParams.get("tab");
      const current = context?.scheduledSnapshotsOnly
        ? ["markets", "assets"].includes(requestedTab)
          ? await readJSON("market:quotes:" + requestedTab, null)
          : await (async () => {
              const values = await Promise.all(["markets", "assets"].map(tab => readJSON("market:quotes:" + tab, null)));
              return { quotes: values.flatMap(value => value?.quotes || []), status: values.every(value => value?.status === "ok") ? "ok" : "degraded", updated_at: values.map(value => value?.updated_at).filter(Boolean).sort()[0] || null };
            })()
        : await readJSON("market:quotes", null);
      const requested = url.searchParams.get("tab");
      const saved = current && { ...current, quotes: (current.quotes || []).filter(quote => {
        const tab = quote.kind === "asset" ? "assets" : "markets";
        return access.tabs[tab] && (!["markets", "assets"].includes(requested) || requested === tab);
      }) };
      const fresh = saved && Date.now() - Date.parse(saved.updated_at || 0) < Number((await site()).quotes_seconds || 60) * 1000;
      if (fresh || context?.scheduledSnapshotsOnly && saved) return snapshot(request,cached(saved));
      const queued = context?.scheduledSnapshotsOnly ? false : await triggerBackground(request, ["quotes"]);
      return snapshot(request,cached(saved ? { ...saved, refreshing: queued } : { status: queued ? "pending" : "unavailable", refreshing: queued, quotes: [], updated_at: null }));
    }
    if (method === "GET" && path === "events") {
      const saved = await readJSON("market:events", null);
      const forceRefresh = url.searchParams.get("refresh") === "1";
      const fresh = saved && !forceRefresh && Date.now() - Date.parse(saved.updated_at || 0) < 3_600_000;
      if (fresh || context?.scheduledSnapshotsOnly && saved) {
        const id = createHash("sha256").update(JSON.stringify(["events"])).digest("hex");
        const active = await readJSON("jobs:background-active:" + id, null);
        return snapshot(request,cached({...saved, refreshing: Boolean(active?.expires_at > Date.now())}));
      }
      const queued = context?.scheduledSnapshotsOnly ? false : await triggerBackground(request, ["events"]);
      return snapshot(request,cached(saved ? { ...saved, refreshing: queued } : { status: queued ? "pending" : "unavailable", refreshing: queued, events: [], sources: [], updated_at: null }));
    }
    if (method === "GET" && path === "weekly") {
      const key = weeklySnapshotKey();
      const start = key.slice("weekly:".length);
      const saved = await readJSON(key, null);
      const forceRefresh = url.searchParams.get("refresh") === "1";
      const fresh = saved && !forceRefresh && Date.now() - Date.parse(saved.updated_at || 0) < 3_600_000;
      if (fresh || context?.scheduledSnapshotsOnly && saved) return snapshot(request,cached(saved));
      const queued = context?.scheduledSnapshotsOnly ? false : await triggerBackground(request, ["weekly"]);
      return jsonResponse(saved ? { ...saved, refreshing: queued } : { status: queued ? "pending" : "unavailable", refreshing: queued, period_start: start, period_end: null, markets: [], items: [], sources: [] });
    }
    if (method === "GET" && path === "summary") {
      const day = summaryDay();
      const cached = await readJSON(`summary:${day}`, null);
      if (cached) return jsonResponse(cached);
      const settings = await site();
      if (process.env.GEMINI_ENABLED !== "true" || !process.env.GEMINI_API_KEY || settings.ai_summary === false) return jsonResponse({ status: "disabled", text: null });
      const queued = context?.scheduledSnapshotsOnly ? false : await triggerBackground(request, ["summary"]);
      return jsonResponse(queued ? { status: "pending", note: "Preparing the daily headline digest…" } : { status: "unavailable", text: null, note: "Daily summary unavailable" }, queued ? 202 : 200, { "Retry-After": "2" });
    }
    const articleMatch = path.match(/^news\/([0-9a-f]{20})\/summary$/);
    if (method === "GET" && articleMatch) {
      const weekly = url.searchParams.get("section") === "weekly";
      const snapshotKey = weekly ? weeklySnapshotKey() : "news:current";
      const data = await readJSON(snapshotKey, null);
      if (!weekly && data?.reader_items?.some(entry => entry.id === articleMatch[1])) {
        return jsonResponse({status:"unavailable", note:"Open the official release for details."});
      }
      const item = data?.items?.find((entry) => entry.id === articleMatch[1]);
      if (!item) return responseError("Article not found; refresh the headlines", 404);
      const cached = await readJSON(`article-summary:${item.id}`, null);
      if (cached && Date.now() - Date.parse(cached.generated_at || 0) < 86_400_000) return jsonResponse(cached.result);
      if (context?.articleSummaryOrigin) {
        try {
          const upstream = new URL(`/api/news/${item.id}/summary`, context.articleSummaryOrigin);
          if (weekly) upstream.searchParams.set("section", "weekly");
          const reply = await fetch(upstream, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
          if ([200, 202, 429].includes(reply.status) && reply.headers.get('Content-Type')?.startsWith('application/json')) {
            return jsonResponse(await reply.json(), reply.status, { 'Retry-After': reply.headers.get('Retry-After') || '2' });
          }
        } catch { /* Keep the public fallback available during a Render cold start. */ }
        return jsonResponse({ status: 'unavailable', note: 'Summary unavailable. Read the original article for details.' });
      }
      const queued = context?.scheduledSnapshotsOnly ? false : await triggerBackground(request, [{ type: "article", id: item.id, ...(weekly && {snapshotKey}) }]);
      return jsonResponse(queued ? { status: "pending" } : { status: "unavailable", note: "Summary unavailable. Read the original article for details." }, queued ? 202 : 200, { "Retry-After": "2" });
    }
    if (method === "GET" && path === "telegram/version") {const data=await (context?.scheduledSnapshotsOnly ? managedTelegramSnapshot() : publicTelegram());return jsonResponse({version:createHash("sha256").update(JSON.stringify(data)).digest("hex"),updated_at:data.updated_at,status:data.status,note:data.note},data.status==="unavailable"?503:200);}
    if (method === "GET" && path === "market-data/version") {
      const [settings, timing, markets, assets, events] = await Promise.all([
        site(), context?.scheduleStatus?.(Date.now(), ['markets','commodities','events']),
        readJSON(context?.scheduledSnapshotsOnly ? 'market:quotes:markets' : 'market:quotes', null),
        context?.scheduledSnapshotsOnly ? readJSON('market:quotes:assets', null) : null,
        readJSON('market:events', null)
      ]);
      const scope = (name, snapshot) => ({
        version: snapshot?.updated_at || null,
        schedule: timing?.datasets[name] || {status:'unknown', next_scheduled_at:null,
          last_success_at:snapshot?.updated_at || null}
      });
      const quotes = scope('markets', markets);
      return jsonResponse({server_time:timing?.server_time || new Date().toISOString(), timezone:'Asia/Kolkata',
        tab_themes_enabled:settings.tab_themes_enabled !== false, quotes, markets:quotes,
        commodities:scope('commodities', context?.scheduledSnapshotsOnly ? assets : markets), events:scope('events', events)});
    }
    if (method === "GET" && path === "telegram") {
      const all=await (context?.scheduledSnapshotsOnly ? managedTelegramSnapshot() : publicTelegram()),version=createHash("sha256").update(JSON.stringify(all)).digest("hex");
      if(all.status==="unavailable")return snapshot(request,{...all,version},503);
      if(!url.searchParams.has("page"))return snapshot(request,{...all,version});
      const requested=Number(url.searchParams.get("page"));if(!Number.isInteger(requested)||requested<1)return responseError("Invalid page",400);
      const page=Math.min(requested,Math.max(1,Math.ceil(all.items.length/10)));
      return snapshot(request,{...all,items:all.items.slice((page-1)*10,page*10),total:all.items.length,page,page_size:10,version});
    }
    if (method === "POST" && path === "migrate/import") return await importLegacyState(request);
    if ((method === "GET" && path === "telegram/config") || (method === "POST" && path === "telegram/ingest")) {
      const secret = process.env.NEWS69_BOT_BRIDGE_SECRET || "";
      if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return responseError("Unauthorized", 401);
      if (method === "GET") {
        const state = await readJSON("telegram:state", null) || {};
        return jsonResponse({ source: state.source || { channel: "news69k", channel_url: "https://t.me/news69k", revision: 0 }, moderation: state.moderation || null, feed: { paused: Boolean(state.feed?.paused) } });
      }
      const body = await request.json().catch(() => null);
      if (!body || !Array.isArray(body.items)) return responseError("Supply Telegram posts");
      const state = await adminTelegramState();
      const moderation = state.moderation || {};
      const oldItems = new Map((state.feed?.items || []).map((item) => [item.id, item]));
      const items = body.items.slice(0, 50).map((item) => {
        if (!item || typeof item.id !== "string" || item.id.length > 80) return null;
        const prior = oldItems.get(item.id);
        const expiry = prior && Object.hasOwn(prior,"expires_at") ? prior.expires_at : Object.hasOwn(item,"expires_at") ? item.expires_at : new Date(Date.parse(item.published_at || new Date().toISOString()) + Number(moderation.default_expiry_minutes || 30) * 60_000).toISOString();
        return { ...item, text: String(item.text || "").slice(0, 6000), expires_at: expiry };
      }).filter(item => item && !(state.feed?.hidden_ids || []).includes(item.id));
      const source = state.source || { channel: "news69k", channel_url: "https://t.me/news69k", revision: 0 };
      const feed = { ...(state.feed || {}), ...(body.feed || {}), channel: source.channel, channel_url: source.channel_url, paused: Boolean(state.feed?.paused), items, updated_at: new Date().toISOString() };
      state.feed = feed; await saveTelegramState(state);
      return jsonResponse({ ok: true, count: feed.items.length });
    }
    if (["tasks/send-digest","tasks/send-digest/status"].includes(path)) {
      const token=process.env.EMAIL_TASK_SECRET||"";
      if(token.length<32||request.headers.get("authorization")!==`Bearer ${token}`)return responseError("Unauthorized",401);
      if(method==="GET"&&path.endsWith("/status"))return jsonResponse(await readJSON("email:worker-status",{status:"idle"}));
      if(method!=="POST"||path.endsWith("/status"))return responseError("Method not allowed",405);
      const {emailUnlocked}=await import("./lib/email.mjs");
      if(!emailUnlocked())return jsonResponse({status:"paused",reason:"Live email delivery is not enabled or configured"},503);
      const queued=await triggerBackground(request,["deliveries"]);return jsonResponse({accepted:queued,status:queued?"queued":"unavailable"},queued?202:503);
    }
    if (method === "POST" && path === "tasks/refresh-news") {
      if (context?.scheduledSnapshotsOnly) return jsonResponse({ accepted: false, status: "scheduled" });
      const secret = process.env.NEWS_REFRESH_SECRET || "";
      if (!secret) return responseError("Refresh authentication is not configured", 503);
      if (request.headers.get("authorization") !== `Bearer ${secret}`) return responseError("Unauthorized", 401);
      const queued = await triggerBackground(request, ["news"]);
      if (!queued) return responseError("Refresh could not be queued", 503);
      await writeJSON("jobs:news-refresh", { status: "queued", last_attempt_at: new Date().toISOString() });
      return jsonResponse({ accepted: true, status: "queued" }, 202);
    }
    if (method === "GET" && path === "tasks/refresh-news/status") {
      const state = await readJSON("jobs:news-refresh", null);
      return jsonResponse({ status: state?.status || "unavailable", updated_at: state?.updated_at || null, last_attempt_at: state?.last_attempt_at || null });
    }
    if (method === "GET" && path === "health") {
      const now = Date.now();
      const timing = await context?.scheduleStatus?.(now);
      const keys = {news:'news:current', markets:timing ? 'market:quotes:markets' : 'market:quotes',
        commodities:timing ? 'market:quotes:assets' : 'market:quotes', events:'market:events',
        weekly:weeklySnapshotKey(), telegram:'telegram:public-snapshot'};
      const providers = Object.fromEntries(await Promise.all(Object.entries(keys).map(async ([name, key]) => {
        const snapshot = await readJSON(key, null);
        const schedule = timing?.datasets[name];
        const saved = name === 'telegram' && snapshot ? schedule?.last_success_at || snapshot.updated_at : snapshot?.updated_at;
        const age = Number.isFinite(Date.parse(saved)) ? Math.floor((now - Date.parse(saved)) / 1000) : null;
        const fresh = Boolean(schedule?.fresh && age !== null && age >= 0 && age <= schedule.interval_seconds);
        const status = schedule?.status === 'paused' ? 'paused' : !snapshot || age === null ? 'unavailable' :
          !schedule ? 'unknown' : !fresh ? 'stale' : schedule.status === 'failed' || schedule.status === 'degraded' ?
          'degraded' : snapshot.status || 'unknown';
        return [name, {status, updated_at:saved || null, age_seconds:age, fresh,
          last_success_at:schedule?.last_success_at || null, collection_status:schedule?.status || 'unknown',
          interval_seconds:schedule?.interval_seconds || null, next_at:schedule?.next_at || null}];
      })));
      const unhealthy = Object.values(providers).some(row => !['ok','paused'].includes(row.status));
      return jsonResponse({ status:unhealthy ? 'degraded' : 'ok', service:'up', phase:8,
        timestamp:new Date(now).toISOString(), display_timezone:'Asia/Kolkata', providers:{...providers, quotes:providers.markets},
        background:{platform:context?.scheduler || 'Netlify Scheduled Functions', schedule:timing ? '* * * * *' : null,
          collection_step_seconds:timing ? 300 : null},
        cache:{backend:context?.storage || 'Netlify Blobs', scope:'shared durable store'} });
    }
    return responseError("Not found", 404);
  } catch (error) {
    console.error("News69 Netlify API failure", error?.name || "Error");
    const status = Number.isInteger(error?.status) ? error.status : path === "news/history" ? 400 : 503;
    return jsonResponse({ error: { message: status === 400 ? error.message : "The request could not be completed. Please retry." } }, status);
  }
};


