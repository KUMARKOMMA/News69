import { DEFAULT_SOURCES } from "./feeds.mjs";

// Only operator-approved HTTPS hosts are reachable through this transport.
// Recheck every redirect, including redirects returned by an approved publisher.
const trusted = new Set([
  ...DEFAULT_SOURCES.flatMap(source => [source.url, source.fallback_url].filter(Boolean).map(url => new URL(url).hostname)),
  ...DEFAULT_SOURCES.map(source => source.publisher_domain).filter(Boolean),
  "www.ecb.europa.eu", "www.boj.or.jp", "www.rbi.org.in", "query1.finance.yahoo.com",
  "finance.yahoo.com", "www.nseindia.in", "www.nseindia.com", "api.nasdaq.com", "www.nasdaq.com",
  ...(process.env.NEWS69_FEED_HOSTS || "").split(",").map(host => host.trim().toLowerCase()).filter(Boolean)
]);
function checked(url, allowedHosts) {
  const target = new URL(url);
  const host = target.hostname;
  if (target.protocol !== "https:" || target.username || target.password || target.port || target.hash ||
      !trusted.has(host) || (allowedHosts && !allowedHosts.some(domain => host === domain || host.endsWith("." + domain)))) {
    throw new Error("Feed host is outside the configured HTTPS publishers");
  }
  return target;
}
export async function validatePublicUrl(url) { checked(url); return true; }

export async function fetchPublicResponse(url, allowedHosts, timeoutMs = 7000, headers = {}, complete) {
  const signal = AbortSignal.timeout(timeoutMs);
  for (let hop = 0; hop <= 3; hop++) {
    const target = checked(url, allowedHosts);
    const response = await fetch(target, { redirect: "manual", signal, headers: { "User-Agent": "News69FeedReader/2.0", ...headers } });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("Location");
      await response.body?.cancel();
      if (!location || hop === 3) throw new Error("Too many or invalid feed redirects");
      url = new URL(location, target).href;
      continue;
    }
    const result = { status: response.status, headers: Object.fromEntries(response.headers), url: target.href, body: "" };
    if (response.status !== 200) {
      await response.body?.cancel();
      if (response.status === 404) return result;
      throw new Error("Publisher returned HTTP " + response.status);
    }
    const decoder = new TextDecoder();
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 3 * 1024 * 1024) throw new Error("Feed exceeds 3 MB");
      const offset = result.body.length;
      result.body += decoder.decode(chunk, { stream: true });
      // Breaking a ReadableStream iterator cancels the unused response body.
      if (complete && complete(result.body, offset)) break;
    }
    result.body += decoder.decode();
    return result;
  }
}
export async function fetchPublicPage(url, hosts, timeout, headers, complete) {
  const response = await fetchPublicResponse(url, hosts, timeout, headers, complete);
  if (response.status !== 200) throw new Error("Publisher returned HTTP " + response.status);
  return response.body;
}
export function fetchFeed(url, timeout) {
  // Ask for XML on the stock publisher routes. Keep custom transports and
  // existing URL checks unchanged. Request uncompressed XML for the sitemap.
  if (url === "https://www.moneycontrol.com/news/news-sitemap.xml") {
    return fetchPublicPage(url, ["www.moneycontrol.com"], timeout, {
      Accept: "application/xml, text/xml;q=0.9", "Accept-Encoding": "identity"
    });
  }
  if (url.startsWith("https://news.google.com/rss/search?")) {
    return fetchPublicPage(url, null, timeout, {Accept:"application/rss+xml, application/xml;q=0.9, text/xml;q=0.8"});
  }
  return fetchPublicPage(url, null, timeout);
}
