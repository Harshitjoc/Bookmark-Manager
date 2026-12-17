'use strict';

/**
 * In-app scheduler. Runs only while the app is open (it is not a Windows service).
 * A task: { name, enabled(), everyMs(), getLast(), setLast(ms), run() }.
 * The "last run" time is recorded before the task starts, so a crashing task cannot loop.
 */
class Scheduler {
  constructor({ tasks, tickMs = 60000, now = Date.now, onError = () => {}, afterTick = async () => {} }) {
    Object.assign(this, { tasks, tickMs, now, onError, afterTick });
    this.busy = false;
  }

  start(initialDelayMs = 10000) {
    this._first = setTimeout(() => {
      this.tick();
      this._interval = setInterval(() => this.tick(), this.tickMs);
      if (this._interval.unref) this._interval.unref();
    }, initialDelayMs);
    if (this._first.unref) this._first.unref();
  }

  stop() { clearTimeout(this._first); clearInterval(this._interval); }

  async tick() {
    if (this.busy) return [];
    this.busy = true;
    const ran = [];
    try {
      for (const t of this.tasks) {
        let due = false;
        try {
          if (!t.enabled()) continue;
          const last = t.getLast();
          due = last == null || this.now() - last >= t.everyMs();
        } catch (e) { this.onError(t.name, e); continue; }
        if (!due) continue;
        t.setLast(this.now());
        ran.push(t.name);
        try { await t.run(); } catch (e) { this.onError(t.name, e); }
      }
      await this.afterTick();
    } finally {
      this.busy = false;
    }
    return ran;
  }
}

module.exports = { Scheduler };
