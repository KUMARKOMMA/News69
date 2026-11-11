import * as cheerio from "cheerio";
import robotsParser from "robots-parser";
import { fetchPublicResponse } from "./feed-fetch.mjs";
import { readJSON, writeJSON } from "./store.mjs";

const ALLOWED_HOSTS = ["reuters.com", "cnbc.com", "economictimes.indiatimes.com", "moneycontrol.com", "livemint.com", "finance.yahoo.com", "asia.nikkei.com", "investing.com", "fool.com", "247wallst.com", "moby.co", "businesswire.com", "prnewswire.com", "barrons.com", "marketwatch.com", "wsj.com", "news.google.com", "axios.com", "theguardian.com", "bbc.com", "bbc.co.uk", "federalreserve.gov"];
const robotsCache = new Map();

function clean(value, max = 220) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
}
function useful(value, headline) {
  const text = clean(value, 1200), words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  if (words.length < 6 || text.length < 35 || /enable javascript|access denied|verify you are human|subscribe to continue|sign in to continue|cookies to continue|checking your browser/i.test(text)) return false;
  if (/^(get|read|follow|find) the latest/i.test(text)) return false;
  const headlineWords = new Set((headline.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []));
  const extra = new Set(words.filter((word) => !headlineWords.has(word) && !["a", "an", "the", "and", "or", "of", "for", "in", "on", "to", "by", "with", "from", "summary", "article", "report", "read", "more", "latest", "news", "company"].includes(word)));
  return extra.size >= 3 && text.toLowerCase() !== headline.toLowerCase();
}
function brief(text) {
  const sentences = (text.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || []).map((part) => part.trim()).filter((part) => part.length > 18);
  let output = "";
  for (const sentence of sentences) {
    const candidate = `${output}${output ? " " : ""}${sentence}`;
    if (candidate.length > 220) break;
    output = candidate;
    if (output.split(/\s+/).length >= 38) break;
  }
  return output || clean(text, 220);
}

async function fromPublisher(item) {
  const target = await resolveArticleUrl(item);
  const page = await fetchRobotsAllowed(target);
  if (!/text\/html|application\/xhtml\+xml/i.test(page.headers["content-type"] || "")) throw new Error("Article is not public HTML");
  const html = page.body.slice(0, 1_500_000);
  const $ = cheerio.load(html);
  const restrictedJsonLd = $("script[type='application/ld+json']").toArray().some((node) => {
    try { return /"isAccessibleForFree"\s*:\s*(false|"false")/i.test(JSON.stringify(JSON.parse($(node).text()))); } catch { return false; }
  });
  $("script,style,noscript,iframe,nav,footer,header,aside,form").remove();
  const pageTitle = $("meta[property='og:title']").attr("content") || $("h1").first().text();
  const headline = new Set((item.headline.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []));
  const title = new Set((clean(pageTitle, 240).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []));
  const overlap = [...headline].filter((word) => title.has(word)).length;
  if (headline.size && overlap < Math.min(3, headline.size)) throw new Error("Article page does not match the headline");
  const metadata = $("meta[property='og:description']").attr("content") || $("meta[name='description']").attr("content") || $("meta[name='twitter:description']").attr("content") || "";
  if (useful(metadata, item.headline)) return { status: "ok", summary: brief(metadata), summary_kind: "article_metadata", source_url: target };
  const pageText = $.root().text().toLowerCase();
  const paywall = restrictedJsonLd || /subscribe to continue reading|subscribe to read the full article|sign in to read the full article|verify you are human|checking your browser|access denied/.test(pageText);
  if (paywall) throw new Error("Article content is restricted");
  const articleText = clean($("article").text() || $("main").text() || $("[itemprop='articleBody']").text(), 16_000);
  if (!useful(articleText, item.headline)) throw new Error("No usable public article text");
  const sentences = (articleText.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || []).map((part) => part.trim()).filter((part) => part.length > 18);
  const selected = sentences.map((sentence, index) => {
    const tokens = new Set((sentence.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []));
    const common = [...headline].filter((word) => tokens.has(word)).length;
    return { sentence, index, score: common + 3 / (index + 1) };
  }).filter((item) => item.sentence.split(/\s+/).length <= 100).sort((a, b) => b.score - a.score).slice(0, 2).sort((a, b) => a.index - b.index).map((item) => item.sentence).join(" ");
  const summary = brief(selected || articleText);
  if (!useful(summary, item.headline)) throw new Error("No distinct public summary");
  return { status: "ok", summary, summary_kind: "article_extract", source_url: target };
}

async function fetchRobotsAllowed(url) {
  let parsed = new URL(url);
  const host = parsed.hostname.toLowerCase();
  const now = Date.now();
  let entry = robotsCache.get(parsed.origin);
  if (!entry || entry.expires_at <= now) {
    const robots = await fetchPublicResponse(`${parsed.origin}/robots.txt`, [host], 6500);
    if (robots.status !== 200 && robots.status !== 404) throw new Error("Robots policy unavailable");
    let checker = null;
    if (robots.status === 200) {
      if (/html/i.test(robots.headers["content-type"] || "")) throw new Error("Robots policy response is not plain text");
      const meaningful = robots.body.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
      if (meaningful.length && !meaningful.some((line) => /^user-agent\s*:/i.test(line))) throw new Error("Robots policy could not be parsed");
      checker = robotsParser(`${parsed.origin}/robots.txt`, robots.body);
    }
    entry = { checker, expires_at: now + (robots.status === 404 ? 6 : 1) * 60 * 60 * 1000 };
    if (robotsCache.size > 128) robotsCache.delete(robotsCache.keys().next().value);
    robotsCache.set(parsed.origin, entry);
  }
  if (entry.checker && !entry.checker.isAllowed(url, "News69SummaryBot")) throw new Error("Publisher robots policy disallows this fetch");
  const page = await fetchPublicResponse(url, ALLOWED_HOSTS, 6500);
  if (page.status !== 200) throw new Error(`Article returned HTTP ${page.status}`);
  const final = new URL(page.url);
  if (!ALLOWED_HOSTS.some((domain) => final.hostname === domain || final.hostname.endsWith(`.${domain}`))) throw new Error("Unsupported article redirect");
  if (final.origin !== parsed.origin) return fetchRobotsAllowed(page.url);
  return page;
}

async function resolveArticleUrl(item) {
  const initial = new URL(item.url);
  if (initial.hostname !== "news.google.com") return item.url;
  const page = await fetchRobotsAllowed(item.url);
  const $ = cheerio.load(page.body);
  const domain = item.publisher_domain || "";
  const candidates = new Set();
  $("link[rel='canonical'][href],meta[property='og:url'][content],a[href]").each((_index, node) => {
    const raw = $(node).attr("href") || $(node).attr("content");
    if (!raw) return;
    try {
      const candidate = new URL(raw, page.url);
      if (domain && (candidate.hostname === domain || candidate.hostname.endsWith(`.${domain}`)) && candidate.pathname.length >= 12) candidates.add(candidate.href);
    } catch { /* Skip malformed publisher links. */ }
  });
  const ranked = [...candidates].map((url) => {
    let label = "";
    $("a[href]").each((_index, node) => {
      try { if (new URL($(node).attr("href"), page.url).href === url) label += ` ${$(node).text()}`; } catch { /* Ignore malformed anchor URLs. */ }
    });
    const words = new Set((`${label} ${url}`.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []));
    return { url, score: [...words].filter((word) => item.headline.toLowerCase().includes(word)).length };
  }).sort((a, b) => b.score - a.score);
  if (!ranked[0]) throw new Error("Google News did not expose a public article link");
  return ranked[0].url;
}

async function aiSummary(item, extracted) {
  const model = process.env.ARTICLE_AI_MODEL || "gemini-2.5-flash-lite";
  const prompt = {
    systemInstruction: { parts: [{ text: "Write a neutral, source-grounded brief of no more than 38 words and 220 characters. Use only facts explicitly present in the supplied article text. If details are unclear, omit them. Do not add market context, causes, prices or investment advice." }] },
    contents: [{ role: "user", parts: [{ text: JSON.stringify({ headline: item.headline, article_text: extracted }) }] }],
    generationConfig: { temperature: 0.1, maxOutputTokens: 180 },
  };
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY }, body: JSON.stringify(prompt), signal: AbortSignal.timeout(7000) });
  if (!response.ok) throw new Error("Summary provider unavailable");
  const payload = await response.json();
  const text = clean((payload.candidates?.[0]?.content?.parts || []).map((part) => part.text || "").join(" "), 220);
  if (!text) throw new Error("Empty summary");
  return { status: "ok", summary: text, summary_kind: "ai_summary", source_url: item.url, note: "AI-generated from the linked source; verify with the original article." };
}

export async function getArticleSummary(item, settings = {}) {
  const key = `article-summary:${item.id}`;
  const cached = await readJSON(key, null);
  if (cached && Date.now() - Date.parse(cached.generated_at || 0) < 86_400_000) return cached.result;
  try {
    const extracted = item.summary && ["publisher_excerpt", "article_metadata", "article_extract"].includes(item.summary_kind) && useful(item.summary, item.headline)
      ? { status: "ok", summary: brief(item.summary), summary_kind: item.summary_kind, source_url: item.url }
      : await fromPublisher(item);
    if (settings.ai_summary && process.env.ARTICLE_AI_ENABLED === "true" && process.env.GEMINI_API_KEY) {
      const day = new Date().toISOString().slice(0, 10);
      const usageKey = `article-ai-usage:${day}`;
      const usage = await readJSON(usageKey, { count: 0 });
      const maximum = Math.min(1000, Math.max(1, Number(process.env.ARTICLE_AI_DAILY_LIMIT) || 10));
      if (usage.count < maximum) {
        await writeJSON(usageKey, { count: usage.count + 1 });
        try {
          const ai = await aiSummary(item, extracted.summary);
          await writeJSON(key, { generated_at: new Date().toISOString(), result: ai });
          return ai;
        } catch { /* Keep the source-extracted brief if optional AI fails. */ }
      }
    }
    await writeJSON(key, { generated_at: new Date().toISOString(), result: extracted });
    return extracted;
  } catch {
    return { status: "unavailable", summary: "", note: "Summary unavailable. Read the original article for details." };
  }
}

