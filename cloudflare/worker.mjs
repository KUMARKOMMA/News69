import api from "./.generated/functions/api.mjs";
import admin from "./.generated/functions/admin.mjs";
import poch from "./.generated/functions/poch-login.mjs";
import password from "./.generated/functions/password-login.mjs";
import email from "./.generated/functions/email-public.mjs";
import delivery from "./.generated/functions/delivery-schedule.mjs";
import { runBackground } from "./.generated/functions/data-refresh-background.mjs";
import { triggerBackground } from "./.generated/functions/lib/background.mjs";
import { mutateJSON } from "./.generated/functions/lib/atomic.mjs";

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    let handler, limiter;
    if (path === "/admin/api/password-session") {
      handler = password;
      limiter = env.PASSWORD_LIMIT;
    } else if (path === "/admin/poch/tickets" || path === "/admin/poch/session") {
      handler = poch;
      limiter = env.POCH_LIMIT;
    } else if (path.startsWith("/admin/api/")) handler = admin;
    else if (path.startsWith("/api/email/")) {
      handler = email;
      limiter = env.EMAIL_LIMIT;
    } else if (path.startsWith("/api/")) handler = api;
    else return new Response("Not found", { status: 404 });
    if (limiter && !(await limiter.limit({ key: ip })).success)
      return new Response("Too many requests", { status: 429, headers: { "Retry-After": "60" } });
    return handler(request, { ip, scheduler: "Cloudflare Cron Triggers", storage: "Cloudflare R2" });
  },
  async scheduled() {
    const request = new Request("https://news69.online/api/tasks/refresh-news");
    await triggerBackground(request, ["news"]);
    const result = await delivery(request);
    if (!result.ok) throw new Error("Delivery scheduling failed");
  },
  async queue(batch) {
    for (const message of batch.messages) {
      const job = message.body;
      const claimed = await mutateJSON(job.key, {}, state => {
        if (state.token !== job.token || state.claimed === job.token) return false;
        state.claimed = job.token;
        return true;
      });
      if (claimed) await runBackground(job);
      message.ack();
    }
  }
};
