import { createHash, randomBytes } from "node:crypto";
import { readJSON, writeJSON } from "./store.mjs";

const digest = (value) => createHash("sha256").update(value).digest("hex");

export async function triggerBackground(request, jobs) {
  const now = Date.now();
  const id = digest(JSON.stringify(jobs.map((job) => typeof job === "string" ? job : `${job.type}:${job.id}`).sort()));
  const activeKey = `jobs:background-active:${id}`;
  const active = await readJSON(activeKey, null);
  if (active?.expires_at > now) return true;
  const token = randomBytes(32).toString("base64url");
  const tokenKey = `jobs:background-token:${digest(token)}`;
  const payload = { jobs, created_at: now, expires_at: now + 60_000, used: false };
  await writeJSON(tokenKey, payload);
  await writeJSON(activeKey, { jobs, expires_at: now + 15 * 60_000 });
  try {
    const endpoint = new URL("/.netlify/functions/data-refresh-background", request.url);
    const response = await fetch(endpoint, { method: "POST", headers: { "x-news69-job-token": token }, signal: AbortSignal.timeout(5000) });
    return response.status === 202 || response.ok;
  } catch {
    await writeJSON(activeKey, { jobs, expires_at: now });
    return false;
  }
}

export async function consumeBackgroundToken(token) {
  if (typeof token !== "string" || token.length < 32 || token.length > 128) return null;
  const key = `jobs:background-token:${digest(token)}`;
  const value = await readJSON(key, null);
  if (!value || value.used || value.expires_at < Date.now()) return null;
  await writeJSON(key, { ...value, used: true });
  return value;
}

