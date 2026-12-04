import { createHash, randomUUID } from "node:crypto";
import { mutateJSON, SKIP_WRITE } from "./atomic.mjs";
import { readJSON } from "./store.mjs";

const queueKey = "jobs:background-queue";
const leaseMillis = 15 * 60_000;
const scheduledJobs = new Set(["news", "markets", "commodities", "events", "weekly", "telegram"]);
const scheduledRunMillis = 3 * 60_000;

function taskName(task) {
  return typeof task === "string" ? task : task.type + ":" + task.id;
}

function taskHash(task) {
  return createHash("sha256").update(JSON.stringify([taskName(task)])).digest("hex");
}

function activeJobKey(task) {
  return "jobs:background-active:" + taskHash(task);
}

export async function hasBackgroundJob(task, now = Date.now()) {
  const job = await readJSON(activeJobKey(task), null);
  return Boolean(job?.expires_at > now);
}

export async function triggerBackground(_request, jobs) {
  const now = Date.now();

  for (const task of jobs) {
    const activeKey = activeJobKey(task);
    const token = randomUUID();
    const acquired = await mutateJSON(activeKey, {}, state => {
      if (state.expires_at > now) return false;
      Object.assign(state, { jobs: [task], token, expires_at: now + leaseMillis });
      return true;
    });

    if (!acquired) continue;

    try {
      await mutateJSON(queueKey, [], pending => {
        pending.push({ jobs: [task], created_at: now, token, activeKey });
      });
    } catch (error) {
      await mutateJSON(activeKey, {}, state => {
        if (state.token === token) state.expires_at = 0;
      });
      throw error;
    }
  }

  return true;
}

export async function takeNextBackgroundJob() {
  for (let skipped = 0; skipped < 8; skipped++) {
    const job = await mutateJSON(queueKey, [], pending => pending.length ? pending.shift() : SKIP_WRITE);
    if (!job) return null;
    if (!job.activeKey || !job.token) continue;
    const claimed = await mutateJSON(job.activeKey, {}, state => {
      const now = Date.now();
      if (state.token !== job.token || !(state.expires_at > now)) return false;
      state.expires_at = now + (scheduledJobs.has(job.jobs[0]) ? scheduledRunMillis : leaseMillis);
      return true;
    });
    if (claimed) return job;
  }
  return null;
}

export async function releaseBackgroundJob(job) {
  if (!job.activeKey || !job.token) return;
  await mutateJSON(job.activeKey, {}, state => {
    if (state.token !== job.token) return false;
    state.expires_at = 0;
    state.jobs = [];
    return true;
  });
}

// Netlify's token endpoint is not used by the Worker preview.
export async function consumeBackgroundToken() { return null; }
