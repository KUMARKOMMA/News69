import { readJSON, versionedJSON } from './.generated/functions/lib/store.mjs';
import { mutateJSON } from './.generated/functions/lib/atomic.mjs';
import { hasBackgroundJob, triggerBackground } from './.generated/functions/lib/background.mjs';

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
export async function collectionSettings() {
  // A storage failure must not turn a saved lock into an unlocked default.
  return (await versionedJSON('admin:state'))?.data?.settings || {};
}
export function collectionAllowed(name, settings) {
  const tabs = settings.tab_access;
  const tab = { commodities: 'assets', events: 'horizon', 'telegram-import': 'telegram' }[name] || name;
  return tabs?.global !== true && tabs?.tabs?.[tab] !== false;
}
export function intervals(settings) {
  return { ...defaults, ...settings.collection_intervals };
}
export async function scheduleStatus(now = Date.now()) {
  const values = intervals(await collectionSettings());
  const entries = await Promise.all(Object.entries(values).map(async ([name, seconds]) => {
    const state = await readJSON('snapshot:schedule:' + name, {});
    return [name, { ...state, interval_seconds: seconds, next_at: new Date(boundary(now, seconds) + seconds * 1000).toISOString() }];
  }));
  return { timezone: 'Asia/Kolkata', server_time: new Date(now).toISOString(), datasets: Object.fromEntries(entries) };
}
export async function enqueueDue(request, time, skipTelegram, settings) {
  for (const [name, seconds] of Object.entries(intervals(settings))) {
    if (!Object.hasOwn(defaults, name) || !collectionAllowed(name, settings) || (skipTelegram && name === 'telegram')) continue;
    const due = boundary(time, seconds);
    const key = 'snapshot:schedule:' + name;
    const now = Date.now();
    const queuedAt = new Date(now).toISOString();
    const canQueue = state => {
      const pending = state.status === 'queued' || state.status === 'running';
      const pendingSince = Date.parse(state.started_at || state.queued_at);
      if (state.boundary > due || (pending && pendingSince > now - 60_000)) return false;
      return !(state.boundary >= due) || pending;
    };
    if (!canQueue(await readJSON(key, {})) || await hasBackgroundJob(name, now)) continue;
    const claimed = await mutateJSON(key, {}, state => {
      if (!canQueue(state)) return false;
      Object.assign(state, { boundary: due, status: 'queued', queued_at: queuedAt });
      delete state.started_at;
      delete state.finished_at;
      delete state.error;
      return true;
    });
    if (!claimed) continue;
    try { await triggerBackground(request, [name]); }
    catch (error) {
      await mutateJSON(key, {}, state => {
        if (state.queued_at !== queuedAt || state.status !== 'queued') return false;
        Object.assign(state, { boundary: due - 1, status: 'failed', error: 'Could not queue refresh' });
        return true;
      });
      console.error("Could not queue scheduled snapshot", name, error?.name || "Error");
    }
  }
}
