import { readJSON, writeJSON } from './.generated/functions/lib/store.mjs';
import { mutateJSON } from './.generated/functions/lib/atomic.mjs';
import { triggerBackground } from './.generated/functions/lib/background.mjs';

export const defaults = { news: 300, markets: 300, commodities: 300, events: 3600, weekly: 21600, telegram: 300 };
const offset = 19800000;
export function boundary(time, seconds) {
  return Math.floor((time + offset) / (seconds * 1000)) * seconds * 1000 - offset;
}
export function validateIntervals(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Supply collection intervals.');
  const result = {};
  for (const name of Object.keys(defaults)) {
    const seconds = Number(value[name]);
    if (!Number.isInteger(seconds) || seconds < 300 || seconds > 86400 || seconds % 60) {
      throw new Error('Use whole minutes between 5 minutes and 24 hours for ' + name + '.');
    }
    result[name] = seconds;
  }
  return result;
}
export async function intervals() {
  const config = await readJSON("snapshot:interval-config", null);
  if (config?.values) return config.values;
  const saved = await readJSON('snapshot:intervals', null);
  if (saved) return saved;
  const state = await readJSON('admin:state', {});
  return { ...defaults, ...state.settings?.collection_intervals };
}
export async function scheduleStatus(now = Date.now()) {
  const values = await intervals();
  const entries = await Promise.all(Object.entries(values).map(async ([name, seconds]) => {
    const state = await readJSON('snapshot:schedule:' + name, {});
    return [name, { ...state, interval_seconds: seconds, next_at: new Date(boundary(now, seconds) + seconds * 1000).toISOString() }];
  }));
  return { timezone: 'Asia/Kolkata', server_time: new Date(now).toISOString(), datasets: Object.fromEntries(entries) };
}
export async function enqueueDue(request, time) {
  for (const [name, seconds] of Object.entries(await intervals())) {
    const due = boundary(time, seconds);
    if ((await readJSON('snapshot:schedule:' + name, {})).boundary >= due) continue;
    const claimed = await mutateJSON('snapshot:schedule:' + name, {}, state => {
      if (state.boundary >= due) return false;
      Object.assign(state, { boundary: due, status: 'queued', queued_at: new Date().toISOString() });
      return true;
    });
    if (!claimed) continue;
    try { await triggerBackground(request, [name]); }
    catch (error) {
      await writeJSON('snapshot:schedule:' + name, { boundary: due - 1, status: 'failed', error: 'Could not queue refresh' });
      throw error;
    }
  }
}
