import { env } from "cloudflare:workers";
import { createHash, randomUUID } from "node:crypto";
import { mutateJSON } from "./atomic.mjs";

export async function triggerBackground(request, jobs) {
  const names = jobs.map(job => typeof job === "string" ? job : job.type + ":" + job.id).sort();
  const id = createHash("sha256").update(JSON.stringify(names)).digest("hex");
  const key = "jobs:background-active:" + id;
  const token = randomUUID();
  const now = Date.now();
  const acquired = await mutateJSON(key, {}, state => {
    if (state.expires_at > now) return false;
    Object.assign(state, { jobs, token, expires_at: now + 900000 });
    return true;
  });
  if (!acquired) return true;
  try {
    await env.JOBS.send({ jobs, created_at: now, token, key });
    return true;
  } catch (error) {
    await mutateJSON(key, {}, state => { if (state.token === token) state.expires_at = 0; });
    throw error;
  }
}

// The queue calls runBackground directly. The HTTP token endpoint is private to Netlify.
export async function consumeBackgroundToken() { return null; }
