'use strict';
const path = require('node:path');
const { readWithRecovery, writeEnvelopeAtomic } = require('../storage/atomicFile');

const SCHEMA = 1;
const MAX_RUNS = 50;

/** Latest result per bookmark, recent run summaries, and scheduler timestamps. Local file only. */
class HealthStore {
  constructor(dir) {
    this.file = path.join(dir, 'health.json');
    this.state = { results: {}, runs: [], meta: {} };
    this._q = Promise.resolve();
  }
  async init() {
    const r = await readWithRecovery(this.file);
    if (r.data) this.state = { results: r.data.results || {}, runs: r.data.runs || [], meta: r.data.meta || {} };
  }
  get results() { return this.state.results; }
  get runs() { return this.state.runs; }
  getMeta(k) { return this.state.meta[k]; }
  setMeta(k, v) { this.state.meta[k] = v; }
  setResult(id, rec) { this.state.results[id] = rec; }
  addRun(run) { this.state.runs = [run, ...this.state.runs].slice(0, MAX_RUNS); }
  /** Drop results for bookmarks that no longer exist. */
  prune(liveIds) {
    for (const id of Object.keys(this.state.results)) if (!liveIds.has(id)) delete this.state.results[id];
  }
  save() {
    const snapshot = JSON.parse(JSON.stringify(this.state));
    const run = this._q.then(() => writeEnvelopeAtomic(this.file, SCHEMA, snapshot));
    this._q = run.catch(() => {});
    return run;
  }
}

module.exports = { HealthStore };
