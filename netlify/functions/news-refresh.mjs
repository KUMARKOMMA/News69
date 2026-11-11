import { refreshNews } from "./lib/news.mjs";
import { writeJSON } from "./lib/store.mjs";

export const config = { schedule: "*/10 * * * *" };

export default async () => {
  const started = new Date().toISOString();
  await writeJSON("jobs:news-refresh", { status: "running", started_at: started });
  try {
    const result = await refreshNews();
    await writeJSON("jobs:news-refresh", { status: result.status, started_at: started, finished_at: new Date().toISOString(), updated_at: result.updated_at, stories: result.items.length, sources: result.sources.length });
  } catch (error) {
    await writeJSON("jobs:news-refresh", { status: "failed", started_at: started, finished_at: new Date().toISOString(), error: error?.name || "Error" });
    throw error;
  }
};

