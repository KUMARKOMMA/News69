import { readJSON, writeJSON, versionedJSON, conditionalJSON } from "./store.mjs";

export const CHANNEL = "news69k";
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

let botFeedInFlight = null;

async function loadBotFeed() {
  const cacheKey = "telegram:bot-feed-cache";
  const cached = await readJSON(cacheKey, null);
  const cachedAt = Date.parse(cached?.fetched_at || "");
  if (cached?.feed && Number.isFinite(cachedAt) && Date.now() - cachedAt < 10_000) return cached.feed;
  if (botFeedInFlight) return botFeedInFlight;

  botFeedInFlight = (async () => {
    try {
      const currentBotOrigin = "https://telegram-bot-multi-user-86lz.onrender.com";
      const configuredBase = (process.env.NEWS69_ADMIN_BRIDGE_URL || "").trim();
      const legacyBotOrigins = new Set([
        "https://pikinavbot-kumar2.onrender.com",
        "https://telegram-bot-multi-user.onrender.com",
      ]);
      const selectedBase = !configuredBase || legacyBotOrigins.has(configuredBase.replace(/\/+$/, ""))
        ? currentBotOrigin
        : configuredBase;
      const base = new URL(selectedBase);
      if (base.protocol !== "https:" || base.username || base.password || base.pathname !== "/" || base.search || base.hash) {
        throw new Error("Telegram bridge URL must be an HTTPS origin");
      }
      const response = await fetch(new URL("/public/news69-channel", base), {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(8000),
        redirect: "error",
      });
      if (!response.ok) throw new Error(`Telegram bridge returned HTTP ${response.status}`);
      const feed = await response.json();
      if (feed?.status !== "ok" || !Array.isArray(feed.items) || feed.items.length > 50) {
        throw new Error("Telegram bridge returned an invalid feed");
      }
      const channel = /^[a-z][a-z0-9_]{4,31}$/.test(String(feed.channel || "")) ? feed.channel : CHANNEL;
      const normalized = {
        status: "ok",
        channel,
        channel_url: `https://t.me/${channel}`,
        items: feed.items.filter((post) => post && typeof post.id === "string").map((post) => ({
          id: post.id.slice(0, 80),
          channel: /^[a-z][a-z0-9_]{4,31}$/.test(String(post.channel || feed.channel || "")) ? (post.channel || feed.channel) : CHANNEL,
          message_id: String(post.message_id || ""),
          text: String(post.text || "").slice(0, 6000),
          published_at: String(post.published_at || ""),
          edited_at: post.edited_at ? String(post.edited_at) : null,
          url: typeof post.url === "string" && /^https:\/\/t\.me\/[a-zA-Z0-9_]+\/\d+$/.test(post.url) ? post.url : "",
          has_media: Boolean(post.has_media),
          expires_at: post.expires_at ? String(post.expires_at) : null,
        })),
        updated_at: String(feed.updated_at || new Date().toISOString()),
        paused: Boolean(feed.paused),
        note: "",
      };
      try {
        await writeJSON(cacheKey, { feed: normalized, fetched_at: new Date().toISOString() });
      } catch {
        // A cache write failure must not hide a successfully fetched public feed.
      }
      return normalized;
    } catch (error) {
      if (cached?.feed) return cached.feed;
      throw error;
    } finally {
      botFeedInFlight = null;
    }
  })();
  return botFeedInFlight;
}

export async function publicTelegram() {
  let state;
  try {
    state = await adminTelegramState();
  } catch {
    state = emptyState();
  }
  const remote = await loadBotFeed();
  const now = Date.now();
  const hidden = new Set(state.feed.hidden_ids || []);
  const localById = new Map((state.feed.items || []).map((post) => [String(post.id), post]));
  const items = remote.items
    .filter((post) => !hidden.has(post.id) && (!post.expires_at || Date.parse(post.expires_at) > now))
    .map((post) => {
      const local = localById.get(post.id);
      return local && Object.hasOwn(local, "expires_at") ? { ...post, expires_at: local.expires_at } : post;
    })
    .filter((post) => !post.expires_at || Date.parse(post.expires_at) > now);
  const paused = Boolean(state.feed.paused || remote.paused);
  return {
    status: "ok",
    items,
    channel: remote.channel || state.source.channel || CHANNEL,
    channel_url: remote.channel_url || `https://t.me/${remote.channel || CHANNEL}`,
    updated_at: remote.updated_at || null,
    paused,
    note: paused ? "Incoming Telegram posts are paused by the owner." : items.length ? "" : "Waiting for new channel posts from the connected bot.",
  };
}

export async function saveTelegramState(value) {
  await conditionalJSON("telegram:state", value, value.__etag);
}

