// Previous completed Monday–Sunday in Asia/Kolkata, matching the collector.
export function weeklySnapshotKey(now = new Date()) {
  const localDay = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit"
  }).format(now);
  const day = new Date(localDay + "T00:00:00Z");
  day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7 - 7);
  return "weekly:" + day.toISOString().slice(0, 10);
}
