import { triggerBackground } from "./lib/background.mjs";

export const config = { schedule: "*/5 * * * *" };

export default async (request) => {
  const queued = await triggerBackground(request, ["telegram-import"]);
  return new Response(null, { status: queued ? 202 : 503 });
};
