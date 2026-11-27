import api from "./.generated/functions/api.mjs";
import admin from "./.generated/functions/admin.mjs";
import poch from "./.generated/functions/poch-login.mjs";
import password from "./.generated/functions/password-login.mjs";
import email from "./.generated/functions/email-public.mjs";
import delivery from "./.generated/functions/delivery-schedule.mjs";
import { runBackground } from "./.generated/functions/data-refresh-background.mjs";
import { triggerBackground, takeNextBackgroundJob } from "./.generated/functions/lib/background.mjs";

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
    } else if (path.startsWith("/admin/api/")) {
      handler = admin;
    } else if (path.startsWith("/api/email/")) {
      handler = email;
      limiter = env.EMAIL_LIMIT;
    } else if (path.startsWith("/api/")) {
      handler = api;
    } else {
      return new Response("Not found", { status: 404 });
    }

    if (limiter && !(await limiter.limit({ key: ip })).success) {
      return new Response("Too many requests", { status: 429, headers: { "Retry-After": "60" } });
    }

    return handler(request, { ip, scheduler: "Cloudflare Cron Triggers", storage: "Cloudflare D1" });
  },

  async scheduled(controller, env) {
    const request = new Request("https://news69.online/api/tasks/refresh-news");
    const minute = new Date(controller.scheduledTime).getUTCMinutes();

    if (minute % 5 === 0) await triggerBackground(request, ["news"]);
    if (minute % 5 === 2) await triggerBackground(request, ["quotes"]);

    const deliveryResult = await delivery(request);
    if (!deliveryResult.ok) throw new Error("Delivery scheduling failed");

    const job = await takeNextBackgroundJob();
    if (job) await runBackground(job);
  }
};
