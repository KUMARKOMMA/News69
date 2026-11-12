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

export async function publicTelegram() {
  const state = await adminTelegramState();
  const now = Date.now();
  const items = (state.feed.items || []).filter((post) => !post.hidden && !(state.feed.hidden_ids || []).includes(post.id) && (!post.expires_at || Date.parse(post.expires_at) > now));
  return { status: "ok", items: items.slice(0, 50), channel: state.feed.channel || CHANNEL, channel_url: state.feed.channel_url || `https://t.me/${CHANNEL}`, updated_at: state.feed.updated_at || null, paused: Boolean(state.feed.paused), note: state.feed.paused ? "Incoming Telegram posts are paused by the owner." : items.length ? "" : "Waiting for new channel posts from the connected bot." };
}

export async function saveTelegramState(value) {
  await conditionalJSON("telegram:state", value, value.__etag);
}

