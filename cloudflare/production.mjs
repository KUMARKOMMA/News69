import worker from "./worker.mjs";
import { serveWebsite } from "./website-assets.mjs";

export default {
  ...worker,
  fetch(request, env, context) {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/api/") || path.startsWith("/admin/api/") ||
        path === "/admin/poch/tickets" || path === "/admin/poch/session") {
      return worker.fetch(request, env, context);
    }
    return serveWebsite(request);
  }
};
