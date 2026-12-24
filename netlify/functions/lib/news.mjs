import { readHistoryPage } from "./history-view.mjs";
import { enqueuePublishing } from "./publishing.mjs";
import { sectorsFor, SECTOR_RULES } from "./sectors.mjs";
import { createHash } from "node:crypto";
import { XMLParser } from "fast-xml-parser";
import { DEFAULT_SOURCES } from "./feeds.mjs";
import { fetchFeed } from "./feed-fetch.mjs";
import { findHistoryArticleKeys, readJSON, removeKey, writeHistoryDay, writeJSON } from "./store.mjs";

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", textNodeName: "#text", trimValues: true });
const REGIONS = ["US", "Europe", "Asia", "India", "Macro"];
let refreshInProcess;
const DAY = 86_400_000;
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
function storyDates(entry, now, after, before) {
  const raw = text(entry.pubDate || entry.published || entry["dc:date"]);
  const published = Date.parse(raw);
  const updated = Date.parse(text(entry.updated));
  // An edit cannot make a confirmed old publication eligible again.
  const stamp = Number.isFinite(published) ? published : updated;
  if (after != null || before != null) {
    if (!Number.isFinite(stamp) || (after != null && stamp < after) || (before != null && stamp >= before)) return null;
  } else if (Number.isFinite(stamp) && (stamp < now - 7 * DAY || stamp > now + 600_000)) return null;
  return {
    published_at:Number.isFinite(published) ? new Date(published).toISOString() : null,
    updated_at:updated >= now - 7 * DAY && updated <= now + 600_000 ? new Date(updated).toISOString() : null,
    date_status:Number.isFinite(published) ? "published" : raw ? "invalid" : "missing",
    collected_at:new Date(now).toISOString()
  };
}

function currentStory(item, now) {
  const stamp = Date.parse(item.published_at || item.updated_at);
  return !Number.isFinite(stamp) || (stamp >= now - 7 * DAY && stamp <= now + 600_000);
}

function canonicalStoryUrl(raw) {
  if (!raw) return "";
  try {
    const url = new URL(raw);
    url.hash = "";
    url.pathname = url.pathname.replace(/\/+$/, "");
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|gclid$|fbclid$|mc_cid$|mc_eid$)/i.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    return url.href;
  } catch { return raw; }
}
function normalizedHeadline(item) {
  let title = (item.headline || "").normalize("NFKC").toLowerCase();
  if (item.delivery === "google_news") {
    title = title.replace(/\s+[-–—|]\s+(?:reuters|moneycontrol(?:\.com)?|axios)$/u, "");
  }
  return title.replace(/([+−-])(?=\d)/gu, sign => sign === "+" ? " plus " : " minus ")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
function uniqueStories(items) {
  const titles = new Set(), urls = new Set();
  return items.filter(item => {
    const title = normalizedHeadline(item), url = canonicalStoryUrl(item.url);
    if ((url && urls.has(url)) || (title && titles.has(title))) return false;
    if (url) urls.add(url);
    if (title) titles.add(title);
    return true;
  });
}
const MONEYCONTROL_RSS = "https://www.moneycontrol.com/rss/marketreports.xml";
const MONEYCONTROL_MAP = "https://www.moneycontrol.com/news/news-sitemap.xml";
const MONEYCONTROL_GOOGLE = "https://news.google.com/rss/search?q=site%3Amoneycontrol.com%2Fnews%2Fbusiness+when%3A7d&hl=en-US&gl=US&ceid=US%3Aen";

// Read only the dated English business listings. Do not fetch article bodies
// or treat an arbitrary sitemap, brand promotion or third-party link as news.
function businessListings(raw) {
  if (!/<urlset(?:\s|>)/.test(raw)) {
    throw new Error(/<html(?:\s|>)/i.test(raw) ? "Publisher returned HTML" : "Missing news sitemap");
  }
  const entries = [], blocks = [];
  for (const [block] of raw.matchAll(/<url(?:\s[^>]*)?>[\s\S]*?<\/url>/g)) {
    if (!block.includes("https://www.moneycontrol.com/news/business/") || block.length > 16000) continue;
    blocks.push(block);
    if (blocks.length === 80) break;
  }
  const listings = parser.parse("<urlset>" + blocks.join("") + "</urlset>");
  for (const node of array(listings.urlset?.url)) {
    const info = node?.["news:news"];
    const published = text(info?.["news:publication_date"]);
    const link = urlSafe(node?.loc);
    if (!link?.startsWith("https://www.moneycontrol.com/news/business/") ||
        !/^en(?:-[a-z]{2})?$/i.test(text(info?.["news:publication"]?.["news:language"])) ||
        !Number.isFinite(Date.parse(published))) continue;
    entries.push({title:info["news:title"], link, pubDate:published});
    if (entries.length === 60) break;
  }
  if (entries.length === 0) throw new Error("Missing business listings");
  return entries;
}

function feedDelivery(source) {
  if (source.via_google) return "google_news";
  return source.id === "moneycontrol" && source.url === MONEYCONTROL_MAP ? "sitemap" : "direct";
}

export function itemsFromXml(raw, source, { publishedAfter = null, publishedBefore = null } = {}) {
  const now = Date.now();
  const document = source.id === "moneycontrol" && source.url === MONEYCONTROL_MAP
    ? {item:businessListings(raw)} : parser.parse(raw);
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
    const dates = storyDates(entry, now, publishedAfter, publishedBefore);
    if (!dates) continue;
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
      ...dates, stale: false,
      delivery: feedDelivery(source),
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
  if (!Array.isArray(configured)) return DEFAULT_SOURCES;
  // Allow a licensed direct feed to replace only the stock Google route.
  // A custom source URL and the owner's enabled/tab settings still win.
  const direct = DEFAULT_SOURCES.find(source => source.id === "reuters" && !source.via_google && source.fallback_url);
  if (!direct) return configured;
  return configured.map(source => source.id === "reuters" && source.url === direct.fallback_url && source.via_google
    ? {...source, name:direct.name, url:direct.url, publisher_domain:direct.publisher_domain,
       via_google:false, fallback_url:direct.fallback_url} : source);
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
  if (additions.length) await writeHistoryDay(key, additions);

  // Keep one extra UTC partition for confirmed exports that cross midnight.
  const oldDay = new Date(dayStart.getTime() - 9 * 86_400_000).toISOString().slice(0, 10);
  await removeKey(`history:${oldDay}`);
  return items;
}

// A failed Google query gets a compact retry on the next scheduled cycle.
// Keep at most one request per configured route per cycle, including recovery.
function recoveryDelay(failures) {
  return failures < 2 ? 0 : Math.min(1800, 600 * 2 ** Math.min(2, failures - 2));
}
function news69FeedPlan(source, previous) {
  const targeted = source.id === "reuters" || source.id === "moneycontrol";
  const failures = previous?.consecutive_failures || 0;
  const compact = targeted && (failures ? failures % 4 !== 0 :
    previous?.query_days === 1 && (previous.compact_successes || 0) < 3);
  function urlFor(url) {
    if (!compact || typeof url !== "string" || !url.startsWith("https://news.google.com/rss/search?")) return url;
    return url.replace(/when(?:%3A|:)7d(?=&|$)/i, "when%3A1d");
  }
  // Replace only the obsolete stock route, never an owner-supplied URL.
  const useMap = source.id === "moneycontrol" && source.url === MONEYCONTROL_RSS && !source.via_google &&
    (previous?.route === "business_map" || (previous?.status === "unavailable" && previous.primary_failure === "NoRecentEntries"));
  let primary = useMap ? MONEYCONTROL_MAP : urlFor(source.url);
  // Use one alternative targeted query during a persistent provider outage.
  // Never add a second Google request to the same collection.
  const targetedQuery = failures >= 3 && previous.failure_reason === "HTTP_503" && failures % 4 !== 3 ||
    previous?.route === "business_query" && !failures && previous.compact_successes < 6;
  if (source.id === "reuters" && source.via_google && targetedQuery &&
      /^https:\/\/news\.google\.com\/rss\/search\?q=site%3Areuters\.com%2Fbusiness\+when%3A7d&hl=en-US&gl=US&ceid=US%3Aen$/i.test(source.url)) {
    primary = source.url.replace("+when%3A7d", "+%28markets+OR+economy+OR+finance%29+when%3A1d");
  }
  let fallback = urlFor(source.fallback_url);
  // The default US edition and the direct feed both failed. Substitute the
  // publisher's home edition in the existing fallback slot, never add a poll.
  if (useMap && source.fallback_url === MONEYCONTROL_GOOGLE &&
      ((failures >= 3 && previous.failure_reason === "HTTP_503" && failures % 4 !== 0) ||
       (!failures && previous?.edition === "IN" && previous.compact_successes < 6))) {
    fallback = MONEYCONTROL_GOOGLE.replace("7d&hl=en-US&gl=US&ceid=US", "1d&hl=en-IN&gl=IN&ceid=IN");
  }
  return { primary, useMap, fallback: fallback && fallback !== primary ? fallback : null, timeout: targeted ? 12000 : undefined };
}
function news69FeedFailure(error) {
  const msg = String(error?.message || "");
  const http = /^(?:Publisher|Feed|Public page) returned HTTP (\d{3})$/.exec(msg);
  if (http) return "HTTP_" + http[1];
  if (msg.includes("No usable recent entries")) return "NoRecentEntries";
  if (msg === "Publisher returned HTML") return "UnexpectedHtml";
  if (msg === "Missing news sitemap") return "InvalidSitemap";
  if (msg === "Missing business listings") return "MissingBusinessListings";
  if (msg.includes("outside the configured HTTPS")) return "UntrustedFeedHost";
  if (msg.includes("Feed exceeds")) return "FeedTooLarge";
  return error?.name || "FeedError";
}
function cachedSource(source, prior, previousItems, failure, now) {
  const last = prior.last_success_at || (prior.status === "ok" ? prior.checked_at : null);
  const age = now - Date.parse(last);
  const items = age >= 0 && age < DAY ? uniqueStories(previousItems.filter(item =>
    item.source_id === source.id && currentStory(item, now))).map(item => ({...item, stale:true})) : [];
  const retry = Date.parse(failure.retry_at);
  return {items, status: {
    id:source.id, name:source.name, status:"unavailable", count:items.length,
    note:items.length ? "Showing cached headlines" : "No recent headlines available",
    last_success_at:last || null, delivery:prior.delivery || items[0]?.delivery || null,
    newest_story_at:items.map(storyTime).sort().at(-1) || null, ...failure,
    retry_after_seconds:Number.isFinite(retry) ? Math.max(0, Math.ceil((retry - now) / 1000)) : 0
  }};
}

async function collectSource(source, previous, previousItems) {
  const now = Date.now();
  const plan = news69FeedPlan(source, previous);
  const primary = plan.useMap ? {route:"business_map"} : {};
  if (previous.primary_failure && plan.fallback) {
    primary.primary_failure = previous.primary_failure;
    primary.primary_failures = previous.primary_failures || 1;
    primary.primary_retry_at = previous.primary_retry_at;
  }
  if (Date.parse(previous.retry_at) > now) {
    return cachedSource(source, previous, previousItems, {
      ...primary, checked_at:previous.checked_at, failure_reason:previous.failure_reason,
      consecutive_failures:previous.consecutive_failures, retry_at:previous.retry_at
    }, now);
  }
  let selected = plan.useMap ? {...source, url:plan.primary, via_google:false} : source;
  let compact = !plan.useMap && plan.primary !== source.url;
  let validated = {};
  try {
    let parsed;
    if (!(plan.fallback && previous.status === "ok" && Date.parse(primary.primary_retry_at) > now)) {
      try {
        const raw = await fetchFeed(plan.primary, plan.timeout);
        // Axios routinely serves over 1 MB of duplicate XML on quiet ticks.
        // Reuse only a full validated 60-story page after a successful fetch
        // of identical bytes and identical publisher metadata. Never reuse on
        // an outage, an incomplete page, expiry or a different source route.
        const largeFeed = selected.id === "axios" && plan.primary === "https://api.axios.com/feed/" &&
          !selected.via_google && raw.length >= 100_000;
        if (largeFeed) {
          const signature = createHash("sha256").update(JSON.stringify([selected.name, selected.region,
            selected.publisher_domain])).update(raw).digest("hex");
          const elapsed = now - Date.parse(previous.parsed_at);
          if (previous.status === "ok" && previous.body_sha256 === signature &&
              previous.count === 60 && elapsed >= 0 && elapsed < 3_600_000) {
            const prior = previousItems.filter(item => item.source_id === selected.id);
            if (prior.length === 60 && prior.every(item => item.id && item.headline && item.url &&
                item.published_at && !item.stale && currentStory(item, now) &&
                (!item.updated_at || Date.parse(item.updated_at) >= now - 7 * DAY))) parsed = prior;
          }
          validated = {body_sha256:signature, parsed_at:parsed ? previous.parsed_at : new Date(now).toISOString()};
        }
        if (!parsed) parsed = itemsFromXml(raw, selected);
      } catch (error) {
        if (!plan.fallback) throw error;
        validated = {};
        primary.primary_failure = news69FeedFailure(error);
        primary.primary_failures = (previous.primary_failures || 0) + 1;
        const delay = recoveryDelay(primary.primary_failures);
        primary.primary_retry_at = delay ? new Date(Date.now() + delay * 1000).toISOString() : null;
      }
    }
    if (!parsed) {
      compact = plan.fallback !== source.fallback_url;
      selected = {...source, url:plan.fallback, via_google:true, name:source.name + " (via Google News)"};
      parsed = itemsFromXml(await fetchFeed(plan.fallback, plan.timeout), selected);
    }
    const items = uniqueStories(parsed);
    const checked = new Date().toISOString();
    // A route change can return dozens of older, previously unseen URLs.
    // Make them readable without replaying the back catalogue to Telegram.
    if (plan.useMap || (source.id === "reuters" && source.via_google)) {
      const last = Date.parse(previous.last_success_at);
      const since = Math.max(now - 15 * 60_000, Number.isFinite(last) ? last : 0);
      for (const item of items) {
        if (!(Date.parse(item.published_at) > since)) item.archive_only = true;
      }
    }
    return {items, status:{
      ...validated,
      id:source.id, name:selected.name, status:"ok", delivery:feedDelivery(selected),
      count:items.length, checked_at:checked, last_success_at:checked,
      newest_story_at:items.map(storyTime).sort().at(-1) || null,
      consecutive_failures:0, retry_after_seconds:0,
      ...(plan.useMap ? {route:"business_map"} : {}),
      ...(plan.useMap && selected.via_google && plan.fallback?.includes("&gl=IN&") ? {edition:"IN"} : {}),
      ...(source.id === "reuters" && plan.primary.includes("+%28markets+OR+economy+OR+finance%29+") ? {route:"business_query"} : {}),
      ...(selected.url === plan.fallback ? primary : {}),
      ...(compact ? {query_days:1, compact_successes:(previous.compact_successes || 0) + 1} : {})
    }};
  } catch (error) {
    const failedAt = Date.now();
    const failures = (previous.consecutive_failures || 0) + 1;
    const delay = recoveryDelay(failures);
    return cachedSource(source, previous, previousItems, {
      ...primary, checked_at:new Date(failedAt).toISOString(), consecutive_failures:failures,
      failure_reason:news69FeedFailure(error), retry_at:delay ? new Date(failedAt + delay * 1000).toISOString() : null
    }, failedAt);
  }
}

// These are independent financial releases, never entries from the failing
// publisher. Limit them to the two built-in routes, including the fallback.
function releaseFeed(source) {
  if (source.id === "reuters" && source.via_google && !source.fallback_url &&
      source.publisher_domain === "reuters.com" &&
      source.url === "https://news.google.com/rss/search?q=site%3Areuters.com%2Fbusiness+when%3A7d&hl=en-US&gl=US&ceid=US%3Aen") {
    return {id:"ecb", name:"European Central Bank", region:"Europe", url:"https://www.ecb.europa.eu/rss/press.html",
      link:/^https:\/\/www\.ecb\.europa\.eu\/{1,2}press\/pr\/date\/\d{4}\/html\/[\w.~-]+\.en\.html$/};
  }
  if (source.id === "moneycontrol" && !source.via_google && source.publisher_domain === "moneycontrol.com" &&
      source.url === MONEYCONTROL_RSS && source.fallback_url === MONEYCONTROL_GOOGLE) {
    return {id:"rbi", name:"Reserve Bank of India", region:"India", url:"https://www.rbi.org.in/pressreleases_rss.xml",
      link:/^https:\/\/www\.rbi\.org\.in\/scripts\/BS_PressReleaseDisplay\.aspx\?prid=\d+$/i};
  }
}

function releaseItems(raw, feed, slot, now) {
  if (raw.length > 256_000) throw Error("Feed exceeds backup limit");
  const entries = array(parser.parse(raw).rss?.channel?.item);
  const items = [];
  for (const entry of entries.slice(0, 30)) {
    const headline = text(entry?.title);
    const url = urlSafe(entry?.link)?.replace("europa.eu//press/", "europa.eu/press/");
    if (!headline || headline.length > 240 || !url || !feed.link.test(url)) continue;
    // RBI's RSS uses Indian local time when the time zone is omitted.
    let pubDate = text(entry.pubDate);
    if (feed.id === "rbi" && /\d{4} \d\d:\d\d:\d\d$/.test(pubDate)) pubDate += " +0530";
    const dates = storyDates({pubDate}, now, now - 7 * DAY, now + 1);
    if (!dates) continue;
    items.push({id:createHashId(url), headline, url, ...dates, region:feed.region,
      source:feed.name + " (backup)", publisher_domain:new URL(url).hostname, publisher_id:feed.id,
      // The existing web and mobile filters use source_id as the tab key.
      source_id:slot, backup_for:slot, delivery:"backup", archive_only:true, stale:false,
      summary:"", summary_kind:"unavailable", image_url:null});
  }
  return uniqueStories(items).sort((a,b) => b.published_at.localeCompare(a.published_at)).slice(0, 6);
}

async function readerBackup(source, status, previous, oldItems) {
  const feed = releaseFeed(source);
  if (!feed) return [];
  const now = Date.now();
  const prior = previous.backup;
  const age = now - Date.parse(prior?.checked_at);
  let items = [];
  let check;
  // Cache failures too. A brief primary recovery must not restart the clock.
  if (prior?.id === feed.id && age >= 0 && age < 3_600_000) {
    items = oldItems.filter(item => item.backup_for === source.id && item.publisher_id === feed.id &&
      feed.link.test(item.url) && Date.parse(item.published_at) >= now - 7 * DAY && Date.parse(item.published_at) <= now);
    check = prior;
  } else if (status.status === "unavailable") {
    check = {id:feed.id, name:feed.name, checked_at:new Date(now).toISOString()};
    try {
      items = releaseItems(await fetchFeed(feed.url, 6500), feed, source.id, Date.now());
      if (!items.length) check.failure_reason = "NoRecentEntries";
    } catch (error) {
      check.failure_reason = news69FeedFailure(error);
    }
  } else return [];
  const active = status.status === "unavailable" && items.length > 0;
  status.backup = {...check, active, count:active ? items.length : 0};
  if (active) status.note += ". Additional releases from " + feed.name;
  return items;
}

// Only the reader receives the extra items. Preserve the original checks,
// retry times and health, and keep history and subscriber editions unchanged.
export function readerSnapshot(snapshot) {
  if (!snapshot?.reader_items) return snapshot;
  const {reader_items, ...output} = snapshot;
  const active = new Set(output.sources.filter(row => row.status === "unavailable" && row.backup?.active).map(row => row.id));
  const ids = new Set(output.items.map(item => item.id));
  const extra = reader_items.filter(item => active.has(item.backup_for) && !ids.has(item.id));
  if (extra.length) output.items = [...output.items, ...extra].sort((a,b) => storyTime(b).localeCompare(storyTime(a)));
  return output;
}

export async function collectNews() {
  const sources = await configuredSources();
  const old = await readJSON("news:current", null);
  const enabled = sources.filter((source) => source.enabled !== false);
  const results = await mapLimit(enabled, 6, async source => {
    const previous = old?.sources?.find(item => item.id === source.id) || {};
    const result = await collectSource(source, previous, old?.items || []);
    result.readerItems = await readerBackup(source, result.status, previous, old?.reader_items || []);
    return result;
  });
  const items = results.flatMap((result) => result.items).sort((a, b) => storyTime(b).localeCompare(storyTime(a))).slice(0, Math.max(60, 60 * sources.length));
  const good = results.filter((result) => result.status.status === "ok").length;
  const payload = { items, sources: results.map((result) => result.status), updated_at: good ? new Date().toISOString() : old?.updated_at || null, status: good && good === enabled.length ? "ok" : items.length ? "degraded" : "unavailable", refreshing: false, last_attempt_at: new Date().toISOString() };
  const releases = results.flatMap(result => result.readerItems);
  if (releases.length) payload.reader_items = releases;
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
  // A downstream mirror also gets the public projection. Separate reader-only
  // stories again before storing or passing items to any delivery code.
  const releases = payload.items.filter(item => item.backup_for);
  if (releases.length) {
    payload.reader_items = releases;
    payload.items = payload.items.filter(item => !item.backup_for);
  }
  // Both operations tolerate retries. Publishing records seen article identities.
  if (payload.items.length) {
    await archive(payload.items);
    await enqueuePublishing(payload.items);
  }
  await writeJSON("news:current", payload);
  return payload;
}

export async function getNews({ region = "All", sector = "All", query = "", source = "all", limit = 60, offset = 0, locate = "", refresh = false, noRefresh = false } = {}) {
  let payload = await readJSON("news:current", null);
  if (!noRefresh && (refresh || !payload || Date.now() - Date.parse(payload.updated_at || 0) > 300_000)) {
    if (!refreshInProcess) refreshInProcess = refreshNews().finally(() => { refreshInProcess = null; });
    try { payload = await refreshInProcess; }
    catch { payload = await readJSON("news:current", null); }
  }
  payload = readerSnapshot(payload) || { items: [], sources: [], updated_at: null, status: "unavailable", refreshing: false };
  const sources = await configuredSources();
  const now = Date.now();
  const successes = new Map((payload.sources || []).map(row => [row.id, Date.parse(row.last_success_at)]));
  const eligible = (payload.items || []).filter(item => currentStory(item, now) &&
    !(item.stale && now - successes.get(item.source_id) >= DAY));
  let items = eligible.map(item => ({...item, sectors: sectorsFor(item)}));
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
  const unique = uniqueStories(items);
  sourceCounts.all = unique.length;
  if (source !== "all") items = uniqueStories(items.filter((item) => item.source_id === source));
  else items = unique;
  if (Object.hasOwn(sourceCounts, source)) sourceCounts[source] = items.length;
  if (locate) {
    payload = { ...payload, story_index: items.findIndex(item => item.id === locate),
      story_source: eligible.find(item => item.id === locate)?.source_id ?? null };
  }
  return { ...payload, items: items.slice(offset, offset + limit), total: items.length, offset, limit, source, source_counts: sourceCounts, source_latest: sourceLatest };
}

export function getHistory(params = new URLSearchParams()) {
  return readHistoryPage(params, day => readJSON(`history:${day}`, []));
}
