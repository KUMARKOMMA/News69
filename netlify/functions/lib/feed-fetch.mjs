import dns from "node:dns/promises";
import https from "node:https";
import ipaddr from "ipaddr.js";

const MAX_BYTES = 3 * 1024 * 1024;
const ALLOWED_REDIRECTS = new Set([301, 302, 303, 307, 308]);

function publicHttps(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.hash || (parsed.port && parsed.port !== "443")) {
    throw new Error("Feed URL must be a public HTTPS address");
  }
  return parsed;
}

function isPublic(address) {
  try { return ipaddr.parse(address).range() === "unicast"; }
  catch { return false; }
}

export async function validatePublicUrl(url) {
  const parsed = publicHttps(url);
  const addresses = await dns.lookup(parsed.hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some((entry) => !isPublic(entry.address))) throw new Error("Private and reserved network destinations are blocked");
  return true;
}

function requestPinned(parsed, address, timeoutMs, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      protocol: "https:", hostname: parsed.hostname, port: 443,
      path: `${parsed.pathname || "/"}${parsed.search}`, method: "GET", servername: parsed.hostname,
      agent: false, timeout: timeoutMs,
      lookup(_hostname, options, callback) {
        // Node 22 may request all addresses for automatic family selection.
        // Return only the validated, pinned address in the requested shape.
        if (options?.all) callback(null, [{ address: address.address, family: address.family }]);
        else callback(null, address.address, address.family);
      },
      headers: { "User-Agent": "News69FeedReader/2.0", Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml", "Accept-Encoding": "identity", ...extraHeaders },
    }, (res) => {
      const status = res.statusCode || 0;
      if (ALLOWED_REDIRECTS.has(status)) {
        res.resume();
        resolve({ status, location: res.headers.location || null, body: "" });
        return;
      }
      if (status === 404) {
        res.resume();
        resolve({ status, location: null, body: "", headers: res.headers });
        return;
      }
      if (status !== 200) {
        res.resume();
        reject(new Error(`Feed returned HTTP ${status}`));
        return;
      }
      let size = 0;
      const chunks = [];
      res.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_BYTES) {
          req.destroy(new Error("Feed exceeds 3 MB"));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => resolve({ status, body: Buffer.concat(chunks).toString("utf8"), headers: res.headers }));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("Feed request timed out")));
    req.on("error", reject);
    req.end();
  });
}

export async function fetchPublicResponse(url, allowedHosts, timeoutMs = 7000, headers = {}) {
  let current = url;
  for (let redirect = 0; redirect <= 3; redirect += 1) {
    const parsed = publicHttps(current);
    const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
    if (allowedHosts && !allowedHosts.some((domain) => host === domain || host.endsWith(`.${domain}`))) throw new Error("Unsupported article host");
    const addresses = await dns.lookup(parsed.hostname, { all: true, verbatim: true });
    if (!addresses.length || addresses.some((entry) => !isPublic(entry.address))) throw new Error("Private and reserved network destinations are blocked");
    const result = await requestPinned(parsed, addresses[0], timeoutMs, headers);
    if (!ALLOWED_REDIRECTS.has(result.status)) return { ...result, url: parsed.href };
    if (!result.location || redirect === 3) throw new Error("Too many or invalid feed redirects");
    current = new URL(result.location, parsed).href;
  }
  throw new Error("Too many feed redirects");
}

export async function fetchPublicPage(url, allowedHosts, timeoutMs = 7000, headers = {}) {
  const result = await fetchPublicResponse(url, allowedHosts, timeoutMs, headers);
  if (result.status !== 200) throw new Error(`Public page returned HTTP ${result.status}`);
  return result.body;
}

export async function fetchFeed(url, timeoutMs = 7000) {
  return fetchPublicPage(url, null, timeoutMs);
}

