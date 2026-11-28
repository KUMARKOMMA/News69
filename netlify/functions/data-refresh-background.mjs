import { importLegacyDatabase } from "./lib/legacy-database.mjs";
import { importMigration } from "./lib/migration.mjs";
import { runEmail } from "./lib/email.mjs";
import { runPublishing } from "./lib/publishing.mjs";
import { consumeBackgroundToken } from "./lib/background.mjs";
import { refreshNews } from "./lib/news.mjs";
import { getQuotes, getWeekly } from "./lib/market.mjs";
import { getEvents } from "./lib/events.mjs";
import { getArticleSummary } from "./lib/article-summary.mjs";
import { buildDailySummary } from "./lib/summary.mjs";
import { syncPublicTelegramImports } from "./lib/telegram.mjs";
import { readJSON, writeJSON } from "./lib/store.mjs";
import { createHash } from "node:crypto";

export const config = { background: true };

export default async (request) => {
  const job = await consumeBackgroundToken(request.headers.get("x-news69-job-token"));
  if (!job) return new Response("Not found", { status: 404 });
  return runBackground(job);
};

export async function runBackground(job) {
  const started = new Date(job.created_at).toISOString();
  const id = job.jobs.map((task) => typeof task === "string" ? task : `${task.type}:${task.id}`).sort().join(",");
  const activeId = createHash("sha256").update(JSON.stringify(job.jobs.map((task) => typeof task === "string" ? task : `${task.type}:${task.id}`).sort())).digest("hex");
  await writeJSON(`jobs:background:${id}`, { status: "running", jobs: job.jobs, started_at: started });
  try {
    for (const task of job.jobs) {
      if (task === "news") {
        await writeJSON("jobs:news-refresh", { status: "running", started_at: started, last_attempt_at: started });
        const result = await refreshNews();
        await writeJSON("jobs:news-refresh", { status: result.status, started_at: started, finished_at: new Date().toISOString(), updated_at: result.updated_at, stories: result.items.length, sources: result.sources.length });
      }
      else if (task === "deliveries") {
        await runEmail();
        for (let i = 0; i < 10; i++) {
          const result = await runPublishing();
          if (!result.processed) break;
          await new Promise(resolve => setTimeout(resolve, 1150));
        }
      }
      else if (task === "telegram-import") {
        try {
          const status = await syncPublicTelegramImports();
          await writeJSON("telegram:sync-status", { ...status, status: "ok" });
        } catch (error) {
          const prior = await readJSON("telegram:sync-status", {});
          await writeJSON("telegram:sync-status", { ...prior, status: "failed", attempted_at: new Date().toISOString(), error: error?.name || "Error" });
          throw error;
        }
      }
      else if (task === "quotes") await getQuotes();
      else if (task === "events") await getEvents(true);
      else if (task === "weekly") await getWeekly();
      else if (task === "summary") {
        const admin = await readJSON("admin:state", null);
        await buildDailySummary(admin?.settings || {});
      }
      else if (task?.type === "legacy-database" && task.id === "news69") await importLegacyDatabase();
      else if (task?.type === "migration" && /^[a-f0-9]{64}$/.test(task.id)) {
        let packageData = await readJSON("migration:package:" + task.id, null);
        if (packageData?.chunked && Number.isInteger(packageData.parts)) {
          let serialized = "";
          for (let index = 0; index < packageData.parts; index++) {
            const chunk = await readJSON("migration:package:" + task.id + ":part:" + index, null);
            if (typeof chunk !== "string") throw new Error("Migration package part unavailable");
            serialized += chunk;
          }
          packageData = JSON.parse(serialized);
        }
        if (!packageData) throw new Error("Migration package unavailable");
        await importMigration(packageData);
      }
      else if (task?.type === "article" && typeof task.id === "string") {
        const latest = await readJSON("news:current", null);
        const item = latest?.items?.find((entry) => entry.id === task.id);
        if (item) {
          const admin = await readJSON("admin:state", null);
          await getArticleSummary(item, admin?.settings || {});
        }
      }
    }
    await writeJSON(`jobs:background:${id}`, { status: "ok", jobs: job.jobs, started_at: started, finished_at: new Date().toISOString() });
  } catch (error) {
    await writeJSON(`jobs:background:${id}`, { status: "failed", jobs: job.jobs, started_at: started, finished_at: new Date().toISOString(), error: error?.name || "Error" });
    if (job.jobs.includes("news")) await writeJSON("jobs:news-refresh", { status: "failed", started_at: started, finished_at: new Date().toISOString(), error: error?.name || "Error" });
    throw error;
  } finally {
    await writeJSON(`jobs:background-active:${activeId}`, { jobs: [], expires_at: 0 });
  }
  return new Response(null, { status: 200 });
}
