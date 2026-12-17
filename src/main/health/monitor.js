'use strict';
const { classify, applyObservation, recheckAfterHours } = require('./classify');

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return '(invalid)'; } };

/**
 * Runs link checks with a global concurrency cap and a per-website pace
 * (one request at a time per site, with a pause between requests).
 */
class LinkMonitor {
  constructor({ store, health, makeChecker, getSettings, now = Date.now, sleep = sleepMs, perHostDelayMs = 1000, confirmGapHours = 12 }) {
    Object.assign(this, { store, health, makeChecker, getSettings, now, sleep, perHostDelayMs, confirmGapHours });
    this.running = false;
    this.cancelled = false;
    this.progress = { done: 0, total: 0, trigger: null, startedAt: null };
  }

  status() { return { running: this.running, cancelled: this.cancelled, ...this.progress }; }
  cancel() { if (this.running) this.cancelled = true; }

  isDue(b, intervalHours) {
    const rec = this.health.results[b.id];
    if (!rec || rec.url !== b.url) return true;
    return (this.now() - Date.parse(rec.checkedAt)) / 3600000 >= recheckAfterHours(rec, intervalHours, this.confirmGapHours);
  }

  /** mode: all | due | unchecked | selection (with ids). Returns a run summary. */
  async run({ mode = 'due', ids = null, trigger = 'manual', concurrency } = {}) {
    if (this.running) throw new Error('A link check is already running.');
    const settings = this.getSettings();
    const limit = Math.min(16, Math.max(1, concurrency || settings.linkCheckConcurrency || 6));
    const intervalHours = settings.linkCheckIntervalHours || 168;

    let list = this.store.getBookmarks().bookmarks.filter((b) => !b.removed);
    if (mode === 'selection') {
      const want = new Set(ids || []);
      list = list.filter((b) => want.has(b.id));
    } else {
      list = list.filter((b) => !b.missingAtSource);
      if (mode === 'due') list = list.filter((b) => this.isDue(b, intervalHours));
      else if (mode === 'unchecked') list = list.filter((b) => !this.health.results[b.id]);
    }

    const byUrl = new Map();
    for (const b of list) {
      if (!byUrl.has(b.url)) byUrl.set(b.url, []);
      byUrl.get(b.url).push(b.id);
    }
    const hosts = new Map();
    for (const url of byUrl.keys()) {
      const h = hostOf(url);
      if (!hosts.has(h)) hosts.set(h, { queue: [], active: 0, nextAt: 0 });
      hosts.get(h).queue.push(url);
    }

    this.running = true;
    this.cancelled = false;
    const startedAt = new Date(this.now()).toISOString();
    this.progress = { done: 0, total: byUrl.size, trigger, startedAt };
    const counts = {};
    const checker = this.makeChecker(settings);
    let sinceSave = 0;

    const pick = () => {
      const t = this.now();
      let best = null;
      for (const st of hosts.values()) {
        if (!st.queue.length || st.active > 0 || st.nextAt > t) continue;
        if (!best || st.nextAt < best.nextAt) best = st;
      }
      return best;
    };
    const queued = () => { for (const st of hosts.values()) if (st.queue.length) return true; return false; };

    const worker = async () => {
      while (!this.cancelled) {
        const st = pick();
        if (!st) { if (!queued()) break; await this.sleep(25); continue; }
        const url = st.queue.shift();
        st.active++;
        let delay = this.perHostDelayMs;
        try {
          let raw;
          try { raw = await checker.check(url); } catch (e) { raw = { error: { code: 'EUNKNOWN', message: e.message } }; }
          const obs = classify(raw, url);
          if (obs.retryAfterSec) delay = Math.max(delay, Math.min(60, obs.retryAfterSec) * 1000);
          const nowIso = new Date(this.now()).toISOString();
          for (const id of byUrl.get(url)) {
            const rec = applyObservation(this.health.results[id], url, obs, nowIso, { confirmGapHours: this.confirmGapHours });
            this.health.setResult(id, rec);
            counts[rec.status] = (counts[rec.status] || 0) + 1;
          }
        } finally {
          st.active--;
          st.nextAt = this.now() + delay;
        }
        this.progress.done++;
        if (++sinceSave >= 50) { sinceSave = 0; await this.health.save(); }
      }
    };

    try {
      await Promise.all(Array.from({ length: limit }, worker));
    } finally {
      const summary = {
        startedAt, finishedAt: new Date(this.now()).toISOString(), trigger, mode,
        checked: this.progress.done, bookmarks: [...byUrl.values()].reduce((n, a) => n + a.length, 0), counts, cancelled: this.cancelled,
      };
      this.health.addRun(summary);
      this.health.setMeta('lastLinkCheckAt', this.now());
      this.running = false;
      await this.health.save();
      this.lastSummary = summary;
    }
    return this.lastSummary;
  }
}

module.exports = { LinkMonitor };
