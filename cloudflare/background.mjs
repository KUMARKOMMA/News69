import { createHash, randomUUID } from "node:crypto";
import { mutateJSON } from "./atomic.mjs";

const queueKey = "jobs:background-queue";

function taskName(task) {
  return typeof task === "string" ? task : task.type + ":" + task.id;
}

function taskHash(task) {
  return createHash("sha256").update(JSON.stringify([taskName(task)])).digest("hex");
}

export async function triggerBackground(_request, jobs) {
  const now = Date.now();

  for (const task of jobs) {
    const activeKey = "jobs:background-active:" + taskHash(task);
    const token = randomUUID();
    const acquired = await mutateJSON(activeKey, {}, state => {
      if (state.expires_at > now) return false;
      Object.assign(state, { jobs: [task], token, expires_at: now + 900000 });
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
  return mutateJSON(queueKey, [], pending => pending.shift() || null);
}

// Netlify's token endpoint is not used by the Worker preview.
export async function consumeBackgroundToken() { return null; }
