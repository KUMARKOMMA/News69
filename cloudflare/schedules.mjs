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
    if (!Number.isInteger(seconds) || seconds < 300 || seconds > 86400 || seconds % 300) {
      throw new Error('Use five-minute steps from 5 minutes to 24 hours for ' + name + '.');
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
  const saved = settings.collection_intervals || {};
  return Object.fromEntries(Object.entries(defaults).map(([name, fallback]) => {
    const seconds = Number(saved[name]);
    // Align legacy minute choices upwards without changing the owner's stored values.
    return [name, Number.isInteger(seconds) && seconds >= 300 && seconds <= 86400
      ? Math.ceil(seconds / 300) * 300 : fallback];
  }));
}
export async function scheduleStatus(now = Date.now(), names = null) {
  const settings = await collectionSettings();
  const values = intervals(settings);
  const entries = await Promise.all(Object.entries(values).filter(([name]) => !names || names.includes(name)).map(async ([name, seconds]) => {
    const state = await readJSON('snapshot:schedule:' + name, {});
    const last = Date.parse(state.last_success_at);
    const age = Number.isFinite(last) ? Math.floor((now - last) / 1000) : null;
    const enabled = collectionAllowed(name, settings);
    const next = new Date(boundary(now, seconds) + seconds * 1000).toISOString();
    const status = enabled ? state.status || 'waiting' : 'paused';
    return [name, { ...state, status, interval_seconds: seconds, next_at: enabled ? next : null,
      next_scheduled_at: enabled ? next : null, last_success_at: state.last_success_at || null,
      age_seconds: age, fresh: enabled && age !== null && age >= 0 && age <= seconds }];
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
