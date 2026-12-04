import { enqueuePublishing } from "./publishing.mjs";
import { sectorsFor, SECTOR_RULES } from "./sectors.mjs";
import { createHash } from "node:crypto";
import { XMLParser } from "fast-xml-parser";
import { DEFAULT_SOURCES } from "./feeds.mjs";
import { fetchFeed } from "./feed-fetch.mjs";
import { findHistoryArticleKeys, readJSON, removeKey, writeJSON } from "./store.mjs";

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", textNodeName: "#text", trimValues: true });
const REGIONS = ["US", "Europe", "Asia", "India", "Macro"];
let refreshInProcess;
async function mapLimit(items, limit, callback) {
  const output = Array(items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      output[index] = await callback(items[index], index);
    }
  }));
  return output;
}
const REGION_RULES = [
  ["India", /\b(nifty|sensex|rbi|india|indian|rupee|mumbai|nse|bse)\b/i],
  ["Asia", /\b(nikkei|hang seng|pboc|boj|china|chinese|japan|japanese|hong kong|asia|kospi|taiwan|korea|korean)\b/i],
  ["Europe", /\b(ftse|dax|ecb|europe|european|eurozone|boe|london|stoxx|germany|britain|france|italy)\b/i],
  ["US", /\b(fed|federal reserve|s&p|nasdaq|wall street|dow|us|united states|american|nvidia|alphabet|google|amazon|apple|microsoft|tesla|boeing|amd|micron)\b|\bu\.s\./i],
  ["Macro", /\b(oil|gold|inflation|rates|bitcoin|crypto|brent|wti|dollar|treasury|bonds)\b/i],
];

function text(value) {
  if (value && typeof value === "object") value = value["#text"] ?? value.__cdata ?? "";
  return String(value ?? "").replace(/<!\[CDATA\[|\]\]>/g, "").replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ").replace(/<[^>]*>/g, " ").replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n))).replace(/&#x([\da-f]+);/gi, (_m, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&apos;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/\s+/g, " ").trim();
}

function array(value) { return value == null ? [] : Array.isArray(value) ? value : [value]; }
function urlSafe(value) {
  try {
    const parsed = new URL(typeof value === "object" ? value["@_href"] ?? value["#text"] : String(value || ""));
    return ["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed.href : null;
  } catch { return null; }
}
function storyRegion(headline, fallback) {
  return REGION_RULES.find(([, rule]) => rule.test(headline))?.[0] || (REGIONS.includes(fallback) ? fallback : "Macro");
}
function parseStamp(value) {
  const parsed = Date.parse(text(value));
  if (!Number.isFinite(parsed)) return null;
  const date = new Date(parsed);
  if (date.getTime() > Date.now() + 600_000 || date.getTime() < Date.now() - 7 * 86_400_000) return null;
  return date.toISOString();
}
export function itemsFromXml(raw, source, { publishedAfter = null, publishedBefore = null } = {}) {
  const document = parser.parse(raw);
  const root = document.rss?.channel || document.feed || document["rdf:RDF"] || document;
  const entries = array(root.item ?? root.entry);
  const items = [];
  for (const entry of entries.slice(0, 60)) {
    const publisherUrl = urlSafe(entry.source?.["@_url"] || entry.source?.["@_href"]);
    const publisherHost = publisherUrl ? new URL(publisherUrl).hostname.toLowerCase() : "";
    if (source.via_google && source.publisher_domain && publisherHost !== source.publisher_domain && !publisherHost.endsWith(`.${source.publisher_domain}`)) continue;
    const headline = text(entry.title).slice(0, 240);
    const articleUrl = urlSafe(entry.link?.["@_href"] || entry.link?.["#text"] || entry.link);
    if (!headline || !articleUrl) continue;
    const rawPublished = entry.pubDate || entry.published || entry["dc:date"] || entry.updated;
    let published = parseStamp(rawPublished);
    if (!published && publishedAfter && publishedBefore) {
      const historical = Date.parse(text(rawPublished));
      if (Number.isFinite(historical) && historical >= publishedAfter && historical < publishedBefore) published = new Date(historical).toISOString();
    }
    if (published && publishedAfter && Date.parse(published) < publishedAfter) continue;
    if (published && publishedBefore && Date.parse(published) >= publishedBefore) continue;
    const updated = parseStamp(entry.updated);
    const excerpt = source.via_google ? "" : text(entry.description || entry.summary || entry["content:encoded"]).slice(0, 220);
    const summary = excerpt && excerpt.split(/\s+/).length >= 7 && excerpt.toLowerCase() !== headline.toLowerCase() ? excerpt : "";
    const domain = source.publisher_domain || new URL(articleUrl).hostname.toLowerCase().replace(/^www\./, "");
    const media = [...array(entry["media:content"]), ...array(entry["media:thumbnail"]), ...array(entry.enclosure)].find(value => value?.["@_url"] && (!value["@_type"] || String(value["@_type"]).startsWith("image/")));
    const imageUrl = urlSafe(media?.["@_url"] || entry.image?.url || entry.image);
    const id = createHashId(articleUrl);
    items.push({
      id, headline, image_url: imageUrl, summary, summary_kind: summary ? "publisher_excerpt" : "unavailable",
      publisher_domain: domain, url: articleUrl, source: source.name, source_id: source.id,
      region: storyRegion(headline, headline.includes("/us-stocks/") ? "US" : source.region),
      published_at: published, updated_at: updated, stale: false,
      delivery: source.via_google ? "google_news" : "direct", collected_at: new Date().toISOString(),
    });
  }
  if (!items.length) throw new Error("No usable recent entries in feed");
  return items;
}

function createHashId(value) {
  // URL identity is deterministic across deploys and deduplicates publisher refreshes.
  return createHash("sha256").update(value).digest("hex").slice(0, 20);
}

function storyTime(item) { return item.updated_at || item.published_at || ""; }

async function configuredSources() {
  const state = await readJSON("admin:state", null);
  const configured = state?.sources;
  return Array.isArray(configured) ? configured : DEFAULT_SOURCES;
}

async function archive(items) {
  const day = new Date().toISOString().slice(0, 10);
  const key = `history:${day}`;
  const dayStart = new Date(`${day}T00:00:00Z`);
  const recentDays = Array.from({ length: 8 }, (_, i) =>
    "history:" + new Date(dayStart.getTime() - i * 86_400_000).toISOString().slice(0, 10));
  const candidates = new Map();
  for (const item of items) {
    if (!item.url) continue;
    const canonical = item.url.split("#")[0].replace(/\/$/, "");
    const keyHash = createHash("sha256").update(`${item.source_id}\0${canonical}`).digest("hex");
    if (!candidates.has(keyHash)) candidates.set(keyHash, item);
  }

  const seen = await findHistoryArticleKeys(recentDays, [...candidates.keys()]);
  const additions = [];
  for (const [keyHash, item] of candidates) {
    if (!seen.has(keyHash)) {
      additions.push({ ...item, key: keyHash, collected_at: item.collected_at || new Date().toISOString() });
    }
  }
  if (additions.length) {
    const merged = new Map(array(await readJSON(key, [])).map(item => [item.key, item]));
    for (const item of additions) merged.set(item.key, item);
    const records = [...merged.values()];
    if (Buffer.byteLength(JSON.stringify(records)) > 4_800_000) {
      throw new Error("Daily archive capacity reached; existing history retained");
    }
    await writeJSON(key, records);
  }

  const oldDay = new Date(dayStart.getTime() - 8 * 86_400_000).toISOString().slice(0, 10);
  await removeKey(`history:${oldDay}`);
  return items;
}

export async function collectNews() {
  const sources = await configuredSources();
  const old = await readJSON("news:current", null);
  const enabled = sources.filter((source) => source.enabled !== false);
  const results = await mapLimit(enabled, 6, async (source) => {
    const checked = new Date().toISOString();
    try {
      let selected = source;
      let parsed;
      try {
        parsed = itemsFromXml(await fetchFeed(source.url), source);
      } catch (firstError) {
        if (!source.fallback_url) throw firstError;
        selected = { ...source, url: source.fallback_url, via_google: true, name: `${source.name} (via Google News)` };
        parsed = itemsFromXml(await fetchFeed(source.fallback_url), selected);
      }
      return { items: parsed, status: { id: source.id, name: selected.name, status: "ok", delivery: selected.via_google ? "google_news" : "direct", count: parsed.length, checked_at: checked, last_success_at: checked, newest_story_at: parsed.map(storyTime).sort().at(-1) || null, consecutive_failures: 0, retry_after_seconds: 0 } };
    } catch (error) {
      const previousStatus = old?.sources?.find((item) => item.id === source.id);
      const lastSuccess = previousStatus?.last_success_at ||
        (previousStatus?.status === "ok" ? previousStatus.checked_at || old.updated_at : null);
      const age = Date.parse(checked) - Date.parse(lastSuccess);
      const stale = age >= 0 && age < 86_400_000
        ? (old?.items || []).filter(item => item.source_id === source.id).map(item => ({ ...item, stale: true }))
        : [];
      return { items: stale, status: { id: source.id, name: source.name, status: "unavailable", note: `Source unavailable${stale.length ? " · showing cached headlines" : ""}`, checked_at: checked, last_success_at: lastSuccess || null, consecutive_failures: (previousStatus?.consecutive_failures || 0) + 1, failure_reason: error?.name || "FeedError" } };
    }
  });
  const items = results.flatMap((result) => result.items).sort((a, b) => storyTime(b).localeCompare(storyTime(a))).slice(0, Math.max(60, 60 * sources.length));
  const good = results.filter((result) => result.status.status === "ok").length;
  const payload = { items, sources: results.map((result) => result.status), updated_at: good ? new Date().toISOString() : old?.updated_at || null, status: good && good === enabled.length ? "ok" : items.length ? "degraded" : "unavailable", refreshing: false, last_attempt_at: new Date().toISOString() };
  await writeJSON("news:current", payload);
  if (good && items.length) { await archive(items); await enqueuePublishing(items); }
  return payload;
}


export async function refreshNews() {
  const response = await fetch("https://news69-worker.kommasvjc.workers.dev/api/news/snapshot", {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error("Cloudflare news snapshot unavailable");
  const payload = await response.json();
  const stamp = Date.parse(payload?.updated_at || "");
  if (!Array.isArray(payload?.items) || !Array.isArray(payload?.sources) ||
      !Number.isFinite(stamp) || Date.now() - stamp > Math.max(900000, (Number((await readJSON("admin:state", {}))?.settings?.collection_intervals?.news) || 300) * 1000 + 600000) ||
      stamp > Date.now() + 60000 || !["ok", "degraded"].includes(payload.status) ||
      payload.items.some(item => !item || typeof item.id !== "string" ||
        typeof item.headline !== "string" || typeof item.url !== "string")) {
    throw new Error("Cloudflare news snapshot is invalid or stale");
  }
  const previous = await readJSON("news:current", null);
  if (Date.parse(previous?.updated_at || "") > stamp) {
    throw new Error("Cloudflare news snapshot predates the saved news");
  }
  // Both operations tolerate retries. Publishing records seen article identities.
  if (payload.items.length) {
    await archive(payload.items);
    await enqueuePublishing(payload.items);
  }
  await writeJSON("news:current", payload);
  return payload;
}

export async function getNews({ region = "All", sector = "All", query = "", source = "all", limit = 60, offset = 0, refresh = false, noRefresh = false } = {}) {
  let payload = await readJSON("news:current", null);
  if (!noRefresh && (refresh || !payload || Date.now() - Date.parse(payload.updated_at || 0) > 300_000)) {
    if (!refreshInProcess) refreshInProcess = refreshNews().finally(() => { refreshInProcess = null; });
    try { payload = await refreshInProcess; }
    catch { payload = await readJSON("news:current", null); }
  }
  payload ||= { items: [], sources: [], updated_at: null, status: "unavailable", refreshing: false };
  const sources = await configuredSources();
  let items = (payload.items || []).map(item => ({...item, sectors: sectorsFor(item)}));
  const sourceLatest = Object.fromEntries(sources.map((item) => [item.id, null]));
  for (const item of items) {
    const stamp = storyTime(item);
    if (stamp && (!sourceLatest[item.source_id] || stamp > sourceLatest[item.source_id])) sourceLatest[item.source_id] = stamp;
  }
  if (region && region !== "All") items = items.filter((item) => item.region === region);
  if (sector !== "All") items = items.filter(item => item.sectors.includes(sector));
  const terms = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  if (terms.length) items = items.filter((item) => terms.every((term) => `${item.headline} ${item.summary || ""}`.toLocaleLowerCase().includes(term)));
  const sourceCounts = Object.fromEntries(sources.map((item) => [item.id, items.filter((story) => story.source_id === item.id).length]));
  const unique = [];
  const seen = new Set();
  for (const item of items) {
    const normalized = item.headline.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    unique.push(item);
  }
  sourceCounts.all = unique.length;
  if (source !== "all") items = items.filter((item) => item.source_id === source);
  else items = unique;
  return { ...payload, items: items.slice(offset, offset + limit), total: items.length, offset, limit, source, source_counts: sourceCounts, source_latest: sourceLatest };
}

export async function getHistory(params = {}) {
  const now = new Date();
  const cutoff = new Date(now.getTime() - 7 * 86_400_000);
  const asOfRaw = params.get("as_of");
  const asOf = asOfRaw ? new Date(asOfRaw) : now;
  if (!Number.isFinite(asOf.getTime()) || asOf < cutoff || asOf > new Date(now.getTime() + 60_000)) throw new Error("Invalid archive snapshot; refresh history");
  const istToday = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const from = params.get("from") || new Date(now.getTime() - 7 * 86_400_000).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const to = params.get("to") || istToday;
  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  if (!datePattern.test(from) || !datePattern.test(to) || from > to) throw new Error("Invalid archive date range");
  const days = [];
  const startTime = Date.parse(`${from}T00:00:00+05:30`), endTime = Date.parse(`${to}T00:00:00+05:30`);
  if (endTime - startTime > 31 * 86_400_000) throw new Error("History date range is too wide");
  for (let time = Date.parse(`${cutoff.toISOString().slice(0, 10)}T00:00:00Z`), end = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`); time <= end; time += 86_400_000) days.push(new Date(time).toISOString().slice(0, 10));
  let items = (await Promise.all(days.map((day) => readJSON(`history:${day}`, [])))).flat().filter((item) => !item.collected_at || Date.parse(item.collected_at) <= asOf);
  const source = params.get("source") || "all", region = params.get("region") || "All", query = (params.get("q") || "").toLocaleLowerCase();
  if (params.get("q")?.length > 120 || !["All", "US", "Europe", "Asia", "India", "Macro"].includes(region)) throw new Error("Invalid archive filters");
  if (source !== "all") items = items.filter((item) => item.source_id === source);
  if (region !== "All") items = items.filter((item) => item.region === region);
  if (query) {
    const terms = query.trim().split(/\s+/).filter(Boolean);
    items = items.filter((item) => terms.every((term) => `${item.headline} ${item.summary || ""}`.toLocaleLowerCase().includes(term)));
  }
  const startUtc = Date.parse(`${from}T00:00:00+05:30`), endUtc = Date.parse(`${to}T00:00:00+05:30`) + 86_400_000;
  items = items.filter((item) => {
    const sortAt = Date.parse(item.published_at || item.collected_at || item.updated_at || 0);
    return sortAt >= startUtc && sortAt < endUtc && sortAt >= cutoff.getTime();
  }).sort((a, b) => (b.published_at || b.collected_at || "").localeCompare(a.published_at || a.collected_at || ""));
  const publishers = [...new Map(items.map((item) => [item.source_id, { id: item.source_id, name: item.source }])).values()].sort((a, b) => a.name.localeCompare(b.name));
  const total = items.length, limit = Math.min(100, Math.max(1, Number(params.get("limit")) || 7)), offset = Math.max(0, Number(params.get("offset")) || 0);
  return { status: "ok", items: items.slice(offset, offset + limit).map((item) => ({ ...item, collected_at: item.collected_at || item.updated_at, summary_kind: item.summary ? "publisher_excerpt" : "unavailable" })), total, offset, limit, has_more: offset + limit < total, as_of: asOf.toISOString(), retention_days: 7, timezone: "Asia/Kolkata", publishers, checked_at: now.toISOString() };
}

