"""Package the generated News69 website as a Worker module."""
import base64
import gzip
import json
import mimetypes
from pathlib import Path

root = Path(__file__).resolve().parents[1]
public = root / "public"
if not (public / "admin/login/index.html").is_file():
    raise SystemExit("Build the public website before packaging the Worker.")
assets = {}
for file in sorted(public.rglob("*")):
    if not file.is_file() or file.name.startswith("_"):
        continue
    path = "/" + file.relative_to(public).as_posix()
    mime = mimetypes.guess_type(path)[0] or "application/octet-stream"
    data = base64.b64encode(gzip.compress(file.read_bytes(), mtime=0)).decode("ascii")
    assets[path] = [mime, data]
module = "const assets = " + json.dumps(assets, separators=(",", ":")) + ";\n"
module += """
export function serveWebsite(request) {
  if (!["GET", "HEAD"].includes(request.method)) return new Response("Method not allowed", {status:405});
  const path = new URL(request.url).pathname;
  const file = assets[path] || assets[path.replace(/\\/$/, "") + "/index.html"];
  if (!Array.isArray(file)) return new Response("Not found", {status:404});
  const body = request.method === "HEAD" ? null : Uint8Array.from(atob(file[1]), c => c.charCodeAt(0));
  return new Response(body, {encodeBody:"manual", headers:{
    "Content-Type":file[0], "Content-Encoding":"gzip", "X-Content-Type-Options":"nosniff",
    "X-Frame-Options":"DENY", "Referrer-Policy":"strict-origin-when-cross-origin",
    "Permissions-Policy":"camera=(), microphone=(), geolocation=()",
    "Cache-Control":path.startsWith("/admin") ? "no-store" : "no-cache"
  }});
}
"""
out = root / "cloudflare" / "website-assets.mjs"
out.parent.mkdir(exist_ok=True)
out.write_text(module)
