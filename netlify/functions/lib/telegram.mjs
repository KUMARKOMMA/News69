import { load } from "cheerio";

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
  const { versionedJSON } = await import("./store.mjs");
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
  messages.each((_, element) => {
    const message = $(element);
    const identity = String(message.attr("data-post") || "").match(/^([a-zA-Z][a-zA-Z0-9_]{4,31})\/([0-9]{1,20})$/);
    if (!identity || identity[1].toLowerCase() !== channel) return;
    const date = message.find(".tgme_widget_message_date time[datetime]").first().attr("datetime");
    if (!date || !Number.isFinite(Date.parse(date))) return;
    const messageId = identity[2];
    if (nextBefore === null || BigInt(messageId) < BigInt(nextBefore)) nextBefore = messageId;
    matchedPosts++;
    const body = message.find(".tgme_widget_message_text").first().clone();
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
      has_media: hasMedia, expires_at: null,
    });
  });
  if (messages.length && !matchedPosts) throw new Error("Telegram preview contained no readable posts");
  const items = [...found.values()].sort((a, b) => {
    const x = BigInt(a.message_id), y = BigInt(b.message_id);
    return x === y ? 0 : x > y ? -1 : 1;
  }).slice(0, 50);
  return {
    status: "ok", mode: "public-preview", channel,
    channel_url: "https://t.me/" + channel,
    items, updated_at: items[0]?.published_at || null, paused: false,
    next_before: nextBefore,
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
    redirect: "error",
  });
  return parsePublicTelegram(await readPreview(response), channel);
}

async function loadPublicTelegram(channel) {
  const posts = new Map();
  let cursor = null;
  let firstPage = null;
  let olderFailed = false;
  let historyCapped = false;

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
  };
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
  const { conditionalJSON } = await import("./store.mjs");
  await conditionalJSON("telegram:state", value, value.__etag);
}

