import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { verifyPassword } from "./lib/password.mjs";
import { mutateJSON } from "./lib/atomic.mjs";
import { migrationStatus, queueMigration, queueLegacyDatabase, pullLegacy, exportMigration, stageMigrationPart, queueStagedMigration } from "./lib/migration.mjs";
import { emailAdmin } from "./lib/email.mjs";
import { publishingStatus, publishingAction } from "./lib/publishing.mjs";
import defaultPolicies from "./lib/default-policies.json" with { type: "json" };
import { DEFAULT_SETTINGS, defaultAdminState } from "./lib/feeds.mjs";
import { fetchFeed, validatePublicUrl } from "./lib/feed-fetch.mjs";
import { itemsFromXml } from "./lib/news.mjs";
import { adminTelegramState, saveTelegramState } from "./lib/telegram.mjs";
import { readJSON, writeJSON, jsonResponse } from "./lib/store.mjs";
import { triggerBackground } from "./lib/background.mjs";

let passwordBusy = false;
const cookieName = "__Host-news69_admin";
const responseError = (message, status) => jsonResponse({ error: { message } }, status);
const secret = () => process.env.NEWS69_ADMIN_BRIDGE_SECRET || "";
const digest = (value) => createHash("sha256").update(value).digest("hex");
const b64url = (value) => Buffer.from(value).toString("base64url");

function sign(value) {
  if (secret().length < 32) throw new Error("Owner sign-in is not configured");
  return createHmac("sha256", secret()).update(value).digest("base64url");
}
function safeEqual(left, right) {
  const a = Buffer.from(String(left)); const b = Buffer.from(String(right));
  return a.length === b.length && timingSafeEqual(a, b);
}
function cookieValue(request) {
  const raw = request.headers.get("cookie") || "";
  const part = raw.split(";").map((item) => item.trim()).find((item) => item.startsWith(cookieName + "="));
  return part ? decodeURIComponent(part.slice(cookieName.length + 1)) : "";
}
function signedPayload(token) {
  const parts = token.split(".");
  if (parts.length !== 2 || !safeEqual(sign(parts[0]), parts[1])) return null;
  try { return JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")); }
  catch { return null; }
}
function originMatches(request) {
  const origin = request.headers.get("origin");
  return Boolean(origin && origin === new URL(request.url).origin);
}
async function readBody(request, maxBytes = 150_000) {
  const raw = await request.text();
  if (Buffer.byteLength(raw, "utf8") > maxBytes) throw Object.assign(new Error("Request body is too large"), { status: 413 });
  try { return JSON.parse(raw); } catch { throw Object.assign(new Error("Supply a JSON object"), { status: 400 }); }
}
async function state() {
  const saved = await readJSON("admin:state", null);
  const value = saved || defaultAdminState();
  return { ...value, sources: Array.isArray(value.sources) ? value.sources : defaultAdminState().sources,
    settings: { ...DEFAULT_SETTINGS, ...(value.settings || {}) }, policies: { ...defaultPolicies, ...(value.policies || {}) }, audit: value.audit || [] };
}
function cookieHeader(token, maxAge = 1800) {
  return `${cookieName}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=Strict`;
}
async function requireOwner(request) {
  const token = cookieValue(request);
  if (!token) return null;
  const payload = signedPayload(token);
  if (!payload || typeof payload.sid !== "string" || !Number.isFinite(payload.exp) || payload.exp <= Date.now()) return null;
  const session = await readJSON(`admin:session:${digest(payload.sid)}`, null);
  if (!session || session.expires_at <= Date.now() || session.expires_at !== payload.exp) return null;
  if (session.password_version && session.password_version !== digest(process.env.NEWS69_ADMIN_PASSWORD_HASH || "")) return null;
  return session;
}
async function requireCsrf(request) {
  const session = await requireOwner(request);
  if (!session) throw Object.assign(new Error("Sign in through your Telegram owner dashboard"), { status: 401 });
  if (!originMatches(request)) throw Object.assign(new Error("Origin rejected"), { status: 403 });
  const supplied = request.headers.get("x-csrf-token") || "";
  if (!supplied || !safeEqual(supplied, session.csrf)) throw Object.assign(new Error("Invalid request token"), { status: 403 });
  return session;
}
function compose(value, csrf = undefined) {
  return { ...value, ...(csrf ? { csrf } : {}), ai_available: process.env.ARTICLE_AI_ENABLED === "true" && Boolean(process.env.GEMINI_API_KEY) };
}
function validateState(data) {
  if (!data || typeof data !== "object" || !Array.isArray(data.sources) || data.sources.length > 40) throw new Error("Use at most 40 news sources");
  for (const source of data.sources) {
    if (!source || typeof source !== "object" || !/^[a-z][a-z0-9_-]{0,39}$/.test(source.id || "") || typeof source.name !== "string" || !source.name.trim() || source.name.length > 80 || !["US", "Europe", "Asia", "India", "Macro"].includes(source.region)) throw new Error("Invalid source configuration");
  }
  if (!data.settings || typeof data.settings !== "object") throw new Error("Invalid site settings");
  const settings = { ...DEFAULT_SETTINGS, ...data.settings };
  if (!/^[\w .'-]{1,60}$/.test(settings.name) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(settings.email) || !["dark", "light", "system"].includes(settings.theme)) throw new Error("Invalid site branding or contact settings");
  for (const [key, low, high] of [["news_seconds", 60, 3600], ["quotes_seconds", 30, 3600], ["telegram_seconds", 5, 300], ["new_badge_seconds", 1, 60]]) {
    if (!Number.isInteger(Number(settings[key])) || Number(settings[key]) < low || Number(settings[key]) > high) throw new Error(`Invalid ${key} setting`);
    settings[key] = Number(settings[key]);
  }
  if (data.settings.collection_intervals) {
    const values = data.settings.collection_intervals;
    settings.collection_intervals = {};
    for (const name of ["news", "markets", "commodities", "events", "weekly", "telegram"]) {
      const seconds = Number(values[name]);
      if (!Number.isInteger(seconds) || seconds < 300 || seconds > 86400 || seconds % 60) throw new Error("Use 5–1440 whole minutes for " + name);
      settings.collection_intervals[name] = seconds;
    }
  }
  if (!data.policies || typeof data.policies !== "object") throw new Error("Invalid policy text");
  for (const key of Object.keys(defaultPolicies)) if (typeof data.policies[key] !== "string" || data.policies[key].length > 40_000) throw new Error("Invalid policy text");
  const tabKeys=["news","markets","assets","horizon","weekly","telegram"];
  const access=data.settings.tab_access||{};
  settings.tab_access={global:access.global===true,tabs:Object.fromEntries(tabKeys.map(key=>[key,access.tabs?.[key]!==false]))};
  return { sources: data.sources, settings, policies: data.policies };
}
function logChange(current, actor, action) {
  return [{ action, actor: String(actor || "Telegram owner").slice(0, 80), at: new Date().toISOString() }, ...(current.audit || [])].slice(0, 100);
}
async function sourceTest(data) {
  if (!data || typeof data.url !== "string" || data.url.length > 1200) throw new Error("Invalid feed URL");
  await validatePublicUrl(data.url);
  const source = { id: "feed-check", name: String(data.name || "Feed check"), url: data.url, region: data.region || "Macro", publisher_domain: String(data.publisher_domain || ""), via_google: data.via_google === true };
  const items = itemsFromXml(await fetchFeed(data.url), source);
  if (!items.length) throw new Error("This feed has no usable recent RSS or Atom entries");
  return { ok: true, count: items.length, sample: items[0].headline, note: "Usable recent RSS/Atom entries found. Check the publisher’s reuse terms before enabling." };
}
function errStatus(error) { return Number.isInteger(error?.status) ? error.status : 400; }


export async function createOwnerSession(actor, passwordVersion = null) {
  const sid = randomBytes(32).toString("base64url"), expiry = Date.now() + 1800000;
  await writeJSON(`admin:session:${digest(sid)}`, { actor, csrf: randomBytes(32).toString("base64url"), expires_at: expiry, ...(passwordVersion ? {password_version:passwordVersion} : {}) });
  const payload = b64url(JSON.stringify({ sid, exp: expiry }));
  return jsonResponse({ ok: true, redirect: "/admin" }, 200, { "Set-Cookie": cookieHeader(`${payload}.${sign(payload)}`) });
}

export async function ownerPasswordSession(request) {
  try {
      if (!originMatches(request)) return responseError("Origin rejected", 403);
      if (!process.env.NEWS69_ADMIN_PASSWORD_HASH || secret().length < 32) return responseError("Password sign-in is not configured", 503);
      const rawCookie = (request.headers.get("cookie") || "").split(";").map(x => x.trim()).find(x => x.startsWith("__Host-news69_login="));
      const prelogin = rawCookie ? signedPayload(rawCookie.slice("__Host-news69_login=".length)) : null;
      if (!prelogin || prelogin.purpose !== "password-login" || prelogin.exp <= Date.now() || !safeEqual(prelogin.csrf, request.headers.get("x-csrf-token") || "")) return responseError("Refresh the sign-in page and try again", 403);
      const body = await readBody(request, 2048);
      if (passwordBusy) return responseError("Sign-in busy. Retry shortly", 429);
      passwordBusy = true;
      try {
        const key = "admin:password-attempts";
        const now = Date.now();
        const allowed = await mutateJSON(key, [], attempts => {
          const recent=attempts.filter(x=>Number.isFinite(x)&&x>now-900000);
          attempts.splice(0,attempts.length,...recent);
          if(attempts.length>=20||attempts.filter(x=>x>now-60000).length>=5)return false;
          attempts.push(now);return true;
        });
        if(!allowed)return responseError("Too many attempts. Wait before trying again",429);
        if (!await verifyPassword(process.env.NEWS69_ADMIN_PASSWORD_HASH, body.password)) return responseError("Incorrect password", 401);
        const sid = randomBytes(32).toString("base64url");
        const expiry = now + 1800000;
        await writeJSON(`admin:session:${digest(sid)}`, { actor: "Website owner", csrf: randomBytes(32).toString("base64url"), expires_at: expiry, password_version: digest(process.env.NEWS69_ADMIN_PASSWORD_HASH) });
        const payload = b64url(JSON.stringify({ sid, exp: expiry }));
        return jsonResponse({ ok: true, redirect: "/admin" }, 200, { "Set-Cookie": cookieHeader(`${payload}.${sign(payload)}`) });
      } finally { passwordBusy = false; }
    
  } catch (error) { if(error?.status)return responseError(error.message,errStatus(error)); console.error("Owner sign-in unavailable",error?.name||"Error"); return responseError("Sign-in is temporarily unavailable",503); }
}

export default async (request) => {
  const url = new URL(request.url);
  const pathname = url.pathname.replace(/^\/.netlify\/functions\/admin\/?/, "").replace(/^\/admin\/api\/?/, "");
  const method = request.method.toUpperCase();
  try {
    if (pathname === "migration/export" && method === "GET") {
      if (!await requireOwner(request)) return responseError("Sign in to continue", 401);
      const query = new URL(request.url).searchParams;
      const part = Number(query.get("part")) || null;
      const exportId = query.get("export_id");
      const data = await exportMigration(part, exportId);
      return new Response(JSON.stringify(data), { status: 200, headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": 'attachment; filename="news69-migration-v2.json"',
        "Cache-Control": "no-store, private",
        "X-Content-Type-Options": "nosniff",
      } });
    }
    if (pathname === "migration/status" && method === "GET") {
      if (!await requireOwner(request)) return responseError("Sign in to continue", 401);
      return jsonResponse(await migrationStatus());
    }
    if (method === "POST" && pathname === "migration/stage") {
      await requireCsrf(request);
      return jsonResponse(await stageMigrationPart(await readBody(request, 3_100_000)));
    }
    if (method === "POST" && pathname === "migration/import-staged") {
      await requireCsrf(request);
      const body = await readBody(request, 1000);
      return jsonResponse(await queueStagedMigration(body.export_id, request));
    }
    if (method === "POST" && ["migration/import", "migration/check", "migration/database"].includes(pathname)) {
      await requireCsrf(request);
      return jsonResponse(pathname === "migration/check" ? await pullLegacy() : pathname === "migration/database" ? await queueLegacyDatabase(request) : await queueMigration(request, await readBody(request, 4500000)));
    }
    if (pathname === "publishing" && ["GET", "POST"].includes(method)) {
      if (method === "GET") { if (!await requireOwner(request)) return responseError("Sign in to continue", 401); return jsonResponse(await publishingStatus()); }
      await requireCsrf(request); return jsonResponse(await publishingAction(await readBody(request)));
    }
    if (pathname === "email" || pathname.startsWith("email/")) {
      const allowed = method === "GET" ? ["email", "email/preview"] : method === "POST" ? ["email/settings", "email/check", "email/test", "email/webhook-setup"] : [];
      if (!allowed.includes(pathname)) return responseError("Not found", 404);
      if (method === "POST") await requireCsrf(request);
      else if (!await requireOwner(request)) return responseError("Sign in to continue", 401);
      return await emailAdmin(request, pathname, method === "POST" ? await readBody(request) : {});
    }
    if (method === "GET" && pathname === "login-config") {
      if (secret().length < 32) return responseError("Owner sign-in is not configured", 503);
      const csrf = randomBytes(32).toString("base64url");
      const payload = b64url(JSON.stringify({ purpose: "password-login", csrf, exp: Date.now() + 600000 }));
      return jsonResponse({ csrf, available: Boolean(process.env.NEWS69_ADMIN_PASSWORD_HASH) }, 200, {
        "Set-Cookie": `__Host-news69_login=${payload}.${sign(payload)}; Path=/; Max-Age=600; Secure; HttpOnly; SameSite=Strict`
      });
    }
    if (method === "POST" && pathname === "session") {
      if (!originMatches(request)) return responseError("Origin rejected", 403);
      if (secret().length < 32) return responseError("Owner sign-in is not configured", 503);
      const body = await readBody(request);
      const ticket = typeof body.ticket === "string" ? body.ticket : "";
      if (!/^[A-Za-z0-9_-]{32,128}$/.test(ticket)) return responseError("Invalid owner ticket", 401);
      const bridge = process.env.NEWS69_ADMIN_BRIDGE_URL || "https://telegram-bot-multi-user.onrender.com";
      let accepted = false;
      try {
        const result = await fetch(new URL("/bridge/news69/session", bridge), {
          method: "POST", headers: { "Authorization": `Bearer ${secret()}`, "Content-Type": "application/json" },
          body: JSON.stringify({ ticket }), signal: AbortSignal.timeout(6000),
        });
        accepted = result.ok;
      } catch { accepted = false; }
      if (!accepted) return responseError("Invalid, expired or already used owner ticket", 401);
      const now = Date.now();
      const sid = randomBytes(32).toString("base64url");
      const expiry = now + 30 * 60_000;
      const csrf = randomBytes(32).toString("base64url");
      await writeJSON(`admin:session:${digest(sid)}`, { actor: "Telegram owner", csrf, expires_at: expiry });
      const tokenPayload = b64url(JSON.stringify({ sid, exp: expiry }));
      const token = `${tokenPayload}.${sign(tokenPayload)}`;
      return jsonResponse({ ok: true }, 200, { "Set-Cookie": cookieHeader(token) });
    }
    if (method === "POST" && pathname === "logout") {
      const session = await requireCsrf(request);
      const token = signedPayload(cookieValue(request));
      if (token?.sid) await writeJSON(`admin:session:${digest(token.sid)}`, { expires_at: 0 });
      return jsonResponse({ ok: true }, 200, { "Set-Cookie": cookieHeader("", 0) });
    }
    if (method === "GET" && pathname === "state") {
      const session = await requireOwner(request);
      if (!session) return responseError("Sign in through your Telegram owner dashboard", 401);
      const value = await state();
      return jsonResponse(compose(value, session.csrf));
    }
    if (method === "POST" && pathname === "state") {
      const session = await requireCsrf(request); const data = await readBody(request); const current = await state();
      if (Number(data.revision) !== Number(current.revision)) return responseError("Settings changed elsewhere. Reload before saving.", 409);
      const clean = validateState(data);
      for (const source of clean.sources) {
        await validatePublicUrl(source.url);
        if (source.fallback_url) await validatePublicUrl(source.fallback_url);
      }
      const value = await mutateJSON("admin:state", defaultAdminState(), actual => {
        if(Number(data.revision)!==Number(actual.revision))throw Object.assign(new Error("Settings changed elsewhere. Reload before saving."),{status:409});
        Object.assign(actual,{...clean,revision:Number(actual.revision)+1,audit:logChange(actual,session.actor,"Updated site settings")});return structuredClone(actual);
      });
      await writeJSON("news:current", { items: [], sources: [], updated_at: null, status: "loading", refreshing: true });
      let scheduleSyncPending = false;
      if (new URL(request.url).hostname === "news69.online" || process.env.CONTEXT === "production") {
        try {
          const sync = await fetch("https://news69-worker.kommasvjc.workers.dev/api/site", { signal: AbortSignal.timeout(8000) });
          const revision = sync.headers.get("X-News69-Schedule-Revision");
          await sync.body?.cancel();
          scheduleSyncPending = !sync.ok || revision === null || Number(revision) < value.revision;
        } catch { scheduleSyncPending = true; }
      }
      return jsonResponse({ ...compose(value, session.csrf), schedule_sync_pending: scheduleSyncPending });
    }
    if (method === "POST" && pathname === "source-test") {
      await requireCsrf(request);
      try { return jsonResponse(await sourceTest(await readBody(request))); }
      catch { return responseError("Could not read a usable public RSS/Atom feed. Check the URL, access restrictions and recent story availability.", 422); }
    }
    if (method === "POST" && pathname === "telegram/source-test") {
      await requireCsrf(request);
      const data = await readBody(request);
      const channel = String(data.channel || "").replace(/^@/, "").trim();
      if (!/^[A-Za-z0-9_]{5,32}$/.test(channel)) return responseError("Enter a public Telegram channel username", 422);
      try {
        const response = await fetch(`https://t.me/s/${encodeURIComponent(channel)}`, { signal: AbortSignal.timeout(7000), headers: { "User-Agent": "Mozilla/5.0 News69/2.0" } });
        const html = response.ok ? await response.text() : "";
        if (!html || !html.toLowerCase().includes(channel.toLowerCase())) return responseError("The public channel could not be verified", 422);
        return jsonResponse({ ok: true, note: `Public channel @${channel} is reachable. Confirm that @Pikinavbot is an administrator before saving.` });
      } catch { return responseError("Could not reach that public Telegram channel", 422); }
    }
    if (method === "POST" && pathname === "telegram/source") {
      const session = await requireCsrf(request);
      const data = await readBody(request);
      const current = await adminTelegramState();
      const channel = String(data.channel || "").replace(/^@/, "").trim();
      if (!/^[A-Za-z0-9_]{5,32}$/.test(channel) || Number(data.revision) !== Number(current.source.revision || 0)) return responseError("Invalid channel or stale configuration; reload and retry", 409);
      const source = { channel, channel_url: `https://t.me/${channel}`, revision: Number(current.source.revision || 0) + 1, can_change: true };
      current.source = source;
      current.feed.channel = channel; current.feed.channel_url = source.channel_url;
      current.audit = [{ action: `Changed Telegram source to @${channel}`, actor: session.actor, at: new Date().toISOString() }, ...(current.audit || [])].slice(0, 100);
      await saveTelegramState(current);
      return jsonResponse({ ok: true, source });
    }
    if (method === "GET" && pathname === "telegram") {
      if (!(await requireOwner(request))) return responseError("Sign in through your Telegram owner dashboard", 401);
      return jsonResponse({ ...(await adminTelegramState()), sync_status: await readJSON("telegram:sync-status", null) });
    }
    if (method === "POST" && pathname === "telegram") {
      await requireCsrf(request); const data = await readBody(request); const current = await adminTelegramState(); const mod = current.moderation; const feed = current.feed;
      switch (data.action) {
        case "retention":
          if (!Number.isInteger(data.minutes) || data.minutes < 1 || data.minutes > 10080) throw new Error("Use 1–10080 whole minutes");
          mod.default_expiry_minutes = data.minutes; break;
        case "rules": {
          const config = data.config;
          if (!config || !config.rules || Object.keys(config.rules).length !== 8 || Object.values(config.rules).some((value) => typeof value !== "boolean") || typeof config.words !== "string" || config.words.length > 2000 || Number(config.revision) !== Number(mod.revision)) throw new Error("Invalid moderation rules; reload and retry");
          const words = config.words.split(",").map((item) => item.trim()).filter(Boolean);
          if (words.length > 50 || words.some((item) => item.length > 100) || (config.rules.words && !words.length)) throw new Error("Use up to 50 blocked phrases, each at most 100 characters");
          mod.rules = config.rules; mod.words = words.join(", "); mod.revision += 1; break;
        }
        case "pause":
          if (typeof data.paused !== "boolean") throw new Error("Invalid pause setting");
          feed.paused = data.paused; break;
      case "source_test": {
          const channel = String(data.channel || "").replace(/^@/, "").trim();
          if (!/^[A-Za-z0-9_]{5,32}$/.test(channel)) throw new Error("Enter a public Telegram channel username");
          const html = await fetch(`https://t.me/s/${encodeURIComponent(channel)}`, { signal: AbortSignal.timeout(7000), headers: { "User-Agent": "Mozilla/5.0 News69/2.0" } }).then((response) => {
            if (!response.ok) throw new Error("Channel is not publicly available");
            return response.text();
          });
          if (!html.toLowerCase().includes(channel.toLowerCase())) throw new Error("The public channel could not be verified");
          return jsonResponse({ ok: true, note: `Public channel @${channel} is reachable. Confirm that @Pikinavbot is an administrator before saving.` });
      }
      case "source": {
          const channel = String(data.channel || "").replace(/^@/, "").trim();
          if (!/^[A-Za-z0-9_]{5,32}$/.test(channel) || Number(data.revision) !== Number(current.source.revision || 0)) throw new Error("Invalid channel or stale configuration; reload and retry");
          current.source = { channel, channel_url: `https://t.me/${channel}`, revision: Number(current.source.revision || 0) + 1, can_change: true };
          feed.channel = channel; feed.channel_url = current.source.channel_url;
          break;
      }
        case "delete": case "expiry": case "approve": case "reject": {
          if (typeof data.id !== "string") throw new Error("Invalid post ID");
          const list = data.action === "approve" || data.action === "reject" ? mod.pending : feed.items;
          const index = list.findIndex((item) => item.id === data.id);
          if (index < 0) throw Object.assign(new Error("Post expired or no longer available"), { status: 404 });
          const post = list[index];
          if (data.action === "delete" || data.action === "reject") { list.splice(index, 1); feed.hidden_ids = [...new Set([...(feed.hidden_ids || []),data.id])].slice(-5000); }
          else if (data.action === "expiry") {
            if (typeof data.enabled !== "boolean") throw new Error("Invalid timer");
            const minutes = Number(data.minutes || 30);
            if (data.enabled && (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080)) throw new Error("Use 1–10080 whole minutes");
            post.expires_at = data.enabled ? new Date(Date.now() + minutes * 60_000).toISOString() : null;
          } else if (data.action === "approve") {
            post.expires_at ||= new Date(Date.now() + mod.default_expiry_minutes * 60_000).toISOString();
            feed.items.unshift(post); list.splice(index, 1);
          }
          mod.log = [{ id: data.id, at: new Date().toISOString(), outcome: data.action, reasons: [] }, ...(mod.log || [])].slice(0, 100);
          break;
        }
        default: throw new Error("Invalid moderation action");
      }
      feed.items = (feed.items || []).slice(0, 50);
      await saveTelegramState(current);
      return jsonResponse({ ok: true });
    }
    if (method === "GET" && pathname === "status") {
      if (!(await requireOwner(request))) return responseError("Sign in through your Telegram owner dashboard", 401);
      const news = await readJSON("news:current", null); const quotes = await readJSON("market:quotes", null); const events = await readJSON("market:events", null);
      return jsonResponse({ services: { news: { status: news?.status || "unavailable", updated_at: news?.updated_at }, quotes: { status: quotes?.status || "unavailable", updated_at: quotes?.updated_at }, events: { status: events?.status || "unavailable", updated_at: events?.updated_at }, telegram: { status: "ok" } }, settings_revision: (await state()).revision });
    }
    if (method === "POST" && pathname === "sources/check") {
      await requireCsrf(request);
      const current = await readJSON("news:current", { items: [], sources: [], status: "loading" });
      await writeJSON("news:current", { ...current, refreshing: true, last_attempt_at: new Date().toISOString() });
      const queued = await triggerBackground(request, ["news"]);
      if (!queued) {
        await writeJSON("news:current", { ...current, refreshing: false });
        return responseError("Source check could not be queued", 503);
      }
      return jsonResponse({ status: "queued" }, 202, { "Retry-After": "2" });
    }
    if (method === "GET" && pathname === "sources/health") {
      if (!(await requireOwner(request))) return responseError("Sign in through your Telegram owner dashboard", 401);
      const news = await readJSON("news:current", null);
      return jsonResponse({ sources: news?.sources || [], refreshing: Boolean(news?.refreshing) });
    }
    if (method === "GET" && pathname === "telegram/source") {
      if (!(await requireOwner(request))) return responseError("Sign in through your Telegram owner dashboard", 401);
      return jsonResponse((await adminTelegramState()).source);
    }
    if (method === "GET" && pathname === "backup") {
      if (!(await requireOwner(request))) return responseError("Sign in through your Telegram owner dashboard", 401);
      const value = await state();
      return jsonResponse({ format: "news69-admin-backup-v1", config: { sources: value.sources, settings: value.settings, policies: value.policies } }, 200, { "Content-Disposition": "attachment; filename=\"news69-settings-backup.json\"" });
    }
    return responseError("Not found", 404);
  } catch (error) {
    return responseError(error.message || "Request failed", errStatus(error));
  }
};


