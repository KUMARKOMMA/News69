import worker from "./worker.mjs";
import { serveWebsite } from "./website-assets.mjs";

export default {
  ...worker,
  fetch(request, env, context) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path.startsWith("/api/") || path.startsWith("/admin/api/") ||
        path === "/admin/poch/tickets" || path === "/admin/poch/session") {
      return worker.fetch(request, env, context);
    }
    if ((request.method === "GET" || request.method === "HEAD") && url.origin !== "https://news69.online") {
      return Response.redirect("https://news69.online" + path + url.search, 308);
    }
    return serveWebsite(request);
  }
};
