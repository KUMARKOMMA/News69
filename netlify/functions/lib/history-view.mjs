export async function readHistoryPage(params, readDay, now = new Date()) {
  const asOfRaw = params.get("as_of");
  const asOf = asOfRaw ? new Date(asOfRaw) : now;
  const dayMs = 86_400_000;
  const cutoff = new Date(asOf.getTime() - 7 * dayMs);
  const oldestAvailable = Date.parse(now.toISOString().slice(0, 10)) - 8 * dayMs;
  if (!Number.isFinite(asOf.getTime()) || cutoff.getTime() < oldestAvailable || asOf.getTime() > now.getTime() + 60_000) {
    throw new Error("Invalid or expired archive snapshot; refresh history");
  }
  const istToday = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(asOf);
  const from = params.get("from") || cutoff.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const to = params.get("to") || istToday;
  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  if (!datePattern.test(from) || !datePattern.test(to) || from > to) throw new Error("Invalid archive date range");
  const days = [];
  const startTime = Date.parse(`${from}T00:00:00+05:30`), endTime = Date.parse(`${to}T00:00:00+05:30`);
  if (endTime - startTime > 31 * 86_400_000) throw new Error("History date range is too wide");
  for (let time = Date.parse(`${cutoff.toISOString().slice(0, 10)}T00:00:00Z`), end = Date.parse(`${asOf.toISOString().slice(0, 10)}T00:00:00Z`); time <= end; time += 86_400_000) days.push(new Date(time).toISOString().slice(0, 10));
  let items = (await Promise.all(days.map(readDay))).flat().filter((item) => !item.collected_at || Date.parse(item.collected_at) <= asOf);
  const story = params.get("story");
  if (story) items = items.filter(item => item.id === story);
  const source = params.get("source") || "all", region = params.get("region") || "All", query = (params.get("q") || "").toLocaleLowerCase();
  if (params.get("q")?.length > 120 || !["All", "US", "Europe", "Asia", "India", "Macro"].includes(region)) throw new Error("Invalid archive filters");
  if (region !== "All") items = items.filter((item) => item.region === region);
  if (query) {
    const terms = query.trim().split(/\s+/).filter(Boolean);
    items = items.filter((item) => terms.every((term) => `${item.headline} ${item.summary || ""}`.toLocaleLowerCase().includes(term)));
  }
  const startUtc = Date.parse(`${from}T00:00:00+05:30`), endUtc = Date.parse(`${to}T00:00:00+05:30`) + 86_400_000;
  items = items.filter((item) => {
    const sortAt = Date.parse(item.published_at || item.collected_at || item.updated_at || 0);
    return sortAt >= startUtc && sortAt < endUtc && sortAt >= cutoff.getTime();
  }).sort((a, b) => (b.published_at || b.collected_at || "").localeCompare(a.published_at || a.collected_at || "") || String(a.key || a.id).localeCompare(String(b.key || b.id)));
  const publishers = [...new Map(items.map((item) => [item.source_id, { id: item.source_id, name: item.source }])).values()].sort((a, b) => a.name.localeCompare(b.name));
  if (source !== "all") items = items.filter((item) => item.source_id === source);
  const total = items.length, limit = Math.min(100, Math.max(1, Number(params.get("limit")) || 7)), offset = Math.max(0, Number(params.get("offset")) || 0);
  return { status: "ok", items: items.slice(offset, offset + limit).map((item) => ({ ...item, collected_at: item.collected_at || item.updated_at, summary_kind: item.summary ? "publisher_excerpt" : "unavailable" })), total, offset, limit, has_more: offset + limit < total, as_of: asOf.toISOString(), retention_days: 7, timezone: "Asia/Kolkata", publishers, checked_at: now.toISOString() };
}
