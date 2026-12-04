import { load } from "cheerio";
import { versionedJSON, conditionalJSON } from "./store.mjs";

export const CHANNEL = "knews69";
const emptyState = () => ({
  moderation: {
    rules: { photo: true, video: false, document: false, forwarded: false, links: false, words: false, duplicate: true, review: false },
    words: "guaranteed profit, join vip", revision: 0, default_expiry_minutes: 30,
    definitions: [
      { id: "photo", name: "Block photo posts", description: "Skip the whole photo post, including its caption." },
      { id: "video", name: "Block videos", description: "Skip videos, animations and video notes." },
      { id: "document", name: "Block documents & attachments", description: "Skip files, audio and voice messages, including photos sent as files." },
      { id: "forwarded", name: "Block forwarded messages", description: "Skip messages marked as forwarded by Telegram; copied text is not identifiable." },
      { id: "links", name: "Block external links", description: "Skip web links, Telegram links and embedded text links." },
      { id: "words", name: "Block selected words", description: "Case-insensitive matching of comma-separated words or phrases in text and captions." },
      { id: "duplicate", name: "Block exact duplicates", description: "Skip identical content received within the previous 30 minutes." },
      { id: "review", name: "Require manual review", description: "Hold allowed posts for owner approval before publishing to the website." },
    ], pending: [], log: [],
  },
  feed: { paused: false, items: [], channel: CHANNEL, channel_url: `https://t.me/${CHANNEL}` },
  source: { channel: CHANNEL, revision: 0, can_change: true },
});

export async function adminTelegramState() {
  const record = await versionedJSON("telegram:state");
  const saved = record?.data;
  const defaults = emptyState();
  const value = { ...defaults, ...(saved || {}), moderation: { ...defaults.moderation, ...(saved?.moderation || {}) }, feed: { ...defaults.feed, ...(saved?.feed || {}) }, source: { ...defaults.source, ...(saved?.source || {}) } };
  Object.defineProperty(value,"__etag",{value:record?.etag||null,enumerable:false});
  return value;
}

// Public feed: no bot credentials, database, Blobs or saved post state.
const MAX_HTML_BYTES = 2_000_000;
const MAX_TELEGRAM_PREVIEW_PAGES = 4;
const MAX_TELEGRAM_TEXT_POSTS = 50;
const TELEGRAM_PREVIEW_CACHE_MS = 10_000;
let publicTelegramCache = null;
let publicTelegramCachedAt = 0;
let publicTelegramPending = null;
function channelName(value = process.env.NEWS69_PUBLIC_TELEGRAM_CHANNEL || CHANNEL) {
  const channel = String(value).trim().replace(/^@/, "").toLowerCase();
  if (!/^[a-z][a-z0-9_]{4,31}$/.test(channel)) throw new Error("Invalid public Telegram channel");
  return channel;
}

export function parsePublicTelegram(html, requestedChannel = CHANNEL) {
  const channel = channelName(requestedChannel);
  const $ = load(html);
  const messages = $(".tgme_widget_message[data-post]");
  if (!messages.length && !$(".tgme_channel_history").length) {
    throw new Error("Telegram public preview is unavailable or its format changed");
  }
  const found = new Map();
  let matchedPosts = 0;
  let nextBefore = null;
  let latestMessageId = null;
  let oldestPublishedAt = Infinity;
  messages.each((_, element) => {
    const message = $(element);
    const identity = String(message.attr("data-post") || "").match(/^([a-zA-Z][a-zA-Z0-9_]{4,31})\/([0-9]{1,20})$/);
    if (!identity || identity[1].toLowerCase() !== channel) return;
    const date = message.find(".tgme_widget_message_date time[datetime]").first().attr("datetime");
    if (!date || !Number.isFinite(Date.parse(date))) return;
    oldestPublishedAt = Math.min(oldestPublishedAt, Date.parse(date));
    const messageId = identity[2];
    if (nextBefore === null || BigInt(messageId) < BigInt(nextBefore)) nextBefore = messageId;
    if (latestMessageId === null || BigInt(messageId) > BigInt(latestMessageId)) latestMessageId = messageId;
    matchedPosts++;
    const messageBody = message.find(".tgme_widget_message_text").first();
    const hasLinks = messageBody.find("a[href]").length > 0;
    const forwarded = message.find(".tgme_widget_message_forwarded_from").length > 0;
    const body = messageBody.clone();
    body.find("script, style, iframe").remove();
    body.find("br").replaceWith("\n");
    let text = body.text().replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").trim().slice(0, 6000);
    const hasMedia = message.find(".tgme_widget_message_photo_wrap, .tgme_widget_message_video_player, .tgme_widget_message_document_wrap, .tgme_widget_message_voice_player, .tgme_widget_message_sticker_wrap").length > 0;
    // This website feed is text-only: omit the entire media post, including its caption.
    if (hasMedia || !text) return;
    const id = messageId;
    found.set(id, {
      id: channel + "/" + id, channel, message_id: id, text,
      published_at: new Date(date).toISOString(), edited_at: null,
      url: "https://t.me/" + channel + "/" + id,
      has_media: hasMedia, has_links: hasLinks, forwarded, expires_at: null,
    });
  });
  if (messages.length && !matchedPosts) throw new Error("Telegram preview contained no readable posts");
  const items = [...found.values()].sort((a, b) => {
    const x = BigInt(a.message_id), y = BigInt(b.message_id);
    return x === y ? 0 : x > y ? -1 : 1;
  });
  return {
    status: "ok", mode: "public-preview", channel,
    channel_url: "https://t.me/" + channel,
    items, updated_at: items[0]?.published_at || null, paused: false,
    next_before: nextBefore,
    oldest_published_at: Number.isFinite(oldestPublishedAt) ? oldestPublishedAt : null,
    latest_message_id: latestMessageId,
    note: items.length ? "" : matchedPosts ? "No text-only posts are available in this channel's public preview." : "No posts are available in this channel's public preview.",
  };
}

async function readPreview(response) {
  if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) {
    throw new Error("Telegram public preview request failed");
  }
  if (Number(response.headers.get("content-length")) > MAX_HTML_BYTES) throw new Error("Telegram preview is too large");
  if (!response.body) throw new Error("Telegram preview is empty");
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_HTML_BYTES) throw new Error("Telegram preview is too large");
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function fetchPublicPreview(channel, before) {
  const url = new URL("https://t.me/s/" + channel);
  if (before) url.searchParams.set("before", before);
  const response = await fetch(url, {
    headers: { Accept: "text/html" },
    signal: AbortSignal.timeout(5000),
    redirect: "follow",
  });
  return parsePublicTelegram(await readPreview(response), channel);
}

async function loadPublicTelegram(channel) {
  const posts = new Map();
  let cursor = null;
  let firstPage = null;
  let olderFailed = false;
  let historyCapped = false;
  let latestMessageId = null;

  for (let page = 0; page < MAX_TELEGRAM_PREVIEW_PAGES && posts.size < MAX_TELEGRAM_TEXT_POSTS; page++) {
    let parsed;
    try {
      parsed = await fetchPublicPreview(channel, cursor);
    } catch (error) {
      if (!firstPage) throw error;
      olderFailed = true;
      break;
    }
    if (!firstPage) firstPage = parsed;
    if (parsed.latest_message_id && (latestMessageId === null || BigInt(parsed.latest_message_id) > BigInt(latestMessageId))) {
      latestMessageId = parsed.latest_message_id;
    }
    for (const item of parsed.items) {
      if (!posts.has(item.message_id)) posts.set(item.message_id, item);
    }

    const next = parsed.next_before;
    if (!next || (cursor !== null && BigInt(next) >= BigInt(cursor))) break;
    if (page === MAX_TELEGRAM_PREVIEW_PAGES - 1 || posts.size >= MAX_TELEGRAM_TEXT_POSTS) {
      historyCapped = posts.size < MAX_TELEGRAM_TEXT_POSTS && Boolean(next);
      break;
    }
    cursor = next;
  }

  const items = [...posts.values()].sort((a, b) => {
    const x = BigInt(a.message_id), y = BigInt(b.message_id);
    return x === y ? 0 : x > y ? -1 : 1;
  }).slice(0, MAX_TELEGRAM_TEXT_POSTS);
  const note = items.length
    ? olderFailed ? "Some older Telegram posts could not be loaded; showing the available text posts."
      : historyCapped ? "Showing the most recent text posts available from Telegram."
        : ""
    : olderFailed ? "Older Telegram posts could not be loaded."
      : firstPage?.note || "No text-only posts are available in this channel's public preview.";

  return {
    status: "ok", mode: "public-preview", channel,
    channel_url: "https://t.me/" + channel,
    items, updated_at: items[0]?.published_at || null, paused: false, note,
    latest_message_id: latestMessageId,
  };
}

function messageId(item) {
  const value = String(item?.message_id || String(item?.id || "").match(/(?:\/|:)([0-9]+)$/)?.[1] || "");
  return /^[0-9]+$/.test(value) ? value : null;
}

function normalizedText(value) {
  return String(value || "").replace(/\s+/g, " ").trim().toLocaleLowerCase();
}

function expiryFor(item, minutes, now) {
  const published = Date.parse(item.published_at || "");
  if (!Number.isFinite(published)) return null;
  const expires = published + minutes * 60_000;
  return expires > now ? new Date(expires).toISOString() : null;
}

function moderationReasons(item, moderation, recentText) {
  const rules = moderation.rules || {};
  const text = normalizedText(item.text);
  const reasons = [];
  if (rules.forwarded && item.forwarded) reasons.push("forwarded post");
  if (rules.links && item.has_links) reasons.push("external link");
  if (rules.words) {
    const words = String(moderation.words || "").split(",").map((word) => normalizedText(word)).filter(Boolean);
    if (words.some((word) => text.includes(word))) reasons.push("selected words");
  }
  if (rules.duplicate && text && recentText.has(text)) reasons.push("duplicate");
  return reasons;
}

// The committed message ID covers a contiguous range. An unfinished scan
// keeps its original high-water mark while continuing from the oldest page.
async function importCheckpoint(state, channel) {
  if (Object.hasOwn(state.public_imports || {}, channel)) return state.public_imports[channel];
  const legacy = await versionedJSON(`telegram:public-import-cursor:${channel}`);
  return { message_id: messageId(legacy?.data) };
}

async function loadImportBatch(channel, checkpoint, expiresBefore) {
  const items = new Map();
  let before = checkpoint.before || null;
  let newest = checkpoint.newest || null;
  for (let page = 0; page < MAX_TELEGRAM_PREVIEW_PAGES; page++) {
    let result;
    try {
      result = await fetchPublicPreview(channel, before);
    } catch (error) {
      if (!page) throw error;
      break; // Retry this same page on the next scheduled pass.
    }
    if (!newest) {
      const latest = result.latest_message_id;
      newest = latest && BigInt(latest) > BigInt(checkpoint.message_id || 0) ? latest : checkpoint.message_id;
    }
    for (const item of result.items) {
      if (!checkpoint.message_id || BigInt(item.message_id) > BigInt(checkpoint.message_id)) {
        items.set(item.id, item);
      }
    }
    const oldest = result.next_before;
    if (!oldest || BigInt(oldest) <= BigInt(checkpoint.message_id || 1) ||
        result.oldest_published_at <= expiresBefore) {
      return { items: [...items.values()], checkpoint: { message_id: newest || checkpoint.message_id } };
    }
    if (before && BigInt(oldest) >= BigInt(before)) {
      throw new Error("Telegram pagination did not advance; retrying the same page next time");
    }
    before = oldest;
  }
  return { items: [...items.values()], checkpoint: { message_id: checkpoint.message_id, before, newest } };
}

// Apply accepted posts, moderation decisions and import position in one
// compare-and-swap, including on pages containing only blocked or media posts.
export async function syncPublicTelegramImports() {
  for (let attempt = 0; attempt < 3; attempt++) {
    const state = await adminTelegramState();
    const channel = channelName(state.source?.channel || state.feed?.channel || CHANNEL);
    const feed = state.feed || {};
    const moderation = state.moderation || {};
    const now = Date.now();
    if (feed.paused) {
      return { channel, checked_at: new Date(now).toISOString(), imported: 0, blocked: 0, reviewed: 0, paused: true };
    }
    const configuredMinutes = Number(moderation.default_expiry_minutes);
    const expiryMinutes = Number.isInteger(configuredMinutes) ? Math.min(10_080, Math.max(1, configuredMinutes)) : 30;
    const checkpoint = await importCheckpoint(state, channel);
    const parsed = await loadImportBatch(channel, checkpoint, now - expiryMinutes * 60_000);
    const hidden = new Set(feed.hidden_ids || []);
    const activeItems = (feed.items || []).filter((item) => !item.hidden && !hidden.has(item.id) && (!item.expires_at || Date.parse(item.expires_at) > now));
    const pending = (moderation.pending || []).filter((item) => !item.expires_at || Date.parse(item.expires_at) > now);
    const known = new Set([...activeItems, ...pending].map((item) => item.id));
    const recentText = new Set([...activeItems, ...pending]
      .filter((item) => now - Date.parse(item.published_at || "") <= 30 * 60_000)
      .map((item) => normalizedText(item.text)).filter(Boolean));
    const nextItems = [...activeItems];
    const nextPending = [...pending];
    const log = [...(moderation.log || [])];
    let imported = 0;
    let blocked = 0;
    let reviewed = 0;

    const newPosts = parsed.items.filter(item => !known.has(item.id) && !hidden.has(item.id))
      .sort((a, b) => Date.parse(a.published_at) - Date.parse(b.published_at));

    for (const item of newPosts) {
      const expiresAt = expiryFor(item, expiryMinutes, now);
      if (!expiresAt) continue;
      const post = { ...item, expires_at: expiresAt, has_media: false };
      const reasons = moderationReasons(post, moderation, recentText);
      if (reasons.length) {
        log.unshift({ id: post.id, at: new Date(now).toISOString(), outcome: "blocked", reasons });
        blocked++;
        continue;
      }
      recentText.add(normalizedText(post.text));
      if (moderation.rules?.review) {
        nextPending.push(post);
        log.unshift({ id: post.id, at: new Date(now).toISOString(), outcome: "review", reasons: [] });
        reviewed++;
      } else {
        nextItems.unshift(post);
        log.unshift({ id: post.id, at: new Date(now).toISOString(), outcome: "allowed", reasons: [] });
        imported++;
      }
    }

    const changed = imported + blocked + reviewed > 0 || activeItems.length !== (feed.items || []).length || pending.length !== (moderation.pending || []).length;
    if (changed) {
      state.feed = {
        ...feed, channel, channel_url: `https://t.me/${channel}`,
        items: nextItems.sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at)).slice(0, 50),
        updated_at: new Date(now).toISOString(),
      };
      state.moderation = { ...moderation, pending: nextPending.slice(-100), log: log.slice(0, 100) };
    }
    if (changed || !Object.hasOwn(state.public_imports || {}, channel) || JSON.stringify(checkpoint) !== JSON.stringify(parsed.checkpoint)) {
      state.public_imports = { ...state.public_imports, [channel]: parsed.checkpoint };
      try {
        await saveTelegramState(state);
      } catch (error) {
        if (error?.status === 409 && attempt < 2) continue;
        throw error;
      }
    }

    return { channel, checked_at: new Date(now).toISOString(), imported, blocked, reviewed, paused: false, catching_up: Boolean(parsed.checkpoint.before) };
  }
  throw new Error("Telegram imports changed concurrently; retry on the next schedule");
}

export async function managedTelegramSnapshot() {
  const saved = await adminTelegramState();
  const channel = channelName(saved.source?.channel || saved.feed.channel || CHANNEL);
  const now = Date.now();
  const hidden = new Set(saved.feed.hidden_ids || []);
  const items = (saved.feed.items || []).flatMap(item => {
    const id = messageId(item);
    if (!id || !item.text || item.hidden || item.has_media || hidden.has(item.id) ||
        (item.expires_at && !(Date.parse(item.expires_at) > now)) ||
        String(item.channel || channel).toLowerCase() !== channel) return [];
    return [{ id: channel + "/" + id, channel, message_id: id, text: item.text, published_at: item.published_at,
      edited_at: item.edited_at ?? null, url: "https://t.me/" + channel + "/" + id, expires_at: item.expires_at ?? null }];
  });
  return { status: "ok", mode: "moderated-import", channel, channel_url: "https://t.me/" + channel,
    paused: Boolean(saved.feed.paused), items, updated_at: saved.feed.updated_at ?? items[0]?.published_at ?? null };
}

export async function publicTelegram() {
  let channel = CHANNEL;
  try {
    channel = channelName();
    if (publicTelegramCache?.channel === channel && Date.now() - publicTelegramCachedAt < TELEGRAM_PREVIEW_CACHE_MS) {
      return structuredClone(publicTelegramCache);
    }
    if (publicTelegramPending) return structuredClone(await publicTelegramPending);

    const pending = loadPublicTelegram(channel);
    publicTelegramPending = pending;
    try {
      const feed = await pending;
      if (feed.status === "ok") {
        publicTelegramCache = feed;
        publicTelegramCachedAt = Date.now();
      }
      return structuredClone(feed);
    } finally {
      if (publicTelegramPending === pending) publicTelegramPending = null;
    }
  } catch {
    return {
      status: "unavailable", mode: "public-preview", channel,
      channel_url: "https://t.me/" + channel, items: [], updated_at: null, paused: false,
      note: "Telegram's public preview is temporarily unavailable. Open the channel in Telegram or try again later.",
    };
  }
}

export async function saveTelegramState(value) {
  await conditionalJSON("telegram:state", value, value.__etag);
}

