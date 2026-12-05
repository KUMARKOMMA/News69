import { cp, mkdir, copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const target = path.join(here, ".generated/functions");
await mkdir(target, { recursive: true });
await cp(path.join(here, "../netlify/functions"), target, { recursive: true });

for (const name of ["background", "feed-fetch", "d1-store", "d1-history", "d1-publishing"]) {
  await copyFile(path.join(here, name + ".mjs"), path.join(target, "lib", name + ".mjs"));
}
