import { triggerBackground } from "../background.mjs";


export default async (request) => {
  const queued = await triggerBackground(request, ["telegram-import"]);
  return new Response(null, { status: queued ? 202 : 503 });
};
