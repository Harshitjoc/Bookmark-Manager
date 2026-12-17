'use strict';
const fs = require('node:fs/promises');
const crypto = require('node:crypto');

const checksumOf = (data) =>
  crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');

/** Read and validate one envelope file. Never throws for bad content. */
async function readEnvelope(filePath) {
  let raw;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (e) {
    return { ok: false, missing: e.code === 'ENOENT', reason: e.code || String(e) };
  }
  try {
    const env = JSON.parse(raw);
    if (!env || typeof env !== 'object' || !('data' in env) || typeof env.schemaVersion !== 'number') {
      return { ok: false, reason: 'bad-envelope' };
    }
    if (env.checksum !== checksumOf(env.data)) return { ok: false, reason: 'checksum-mismatch' };
    return { ok: true, envelope: env };
  } catch {
    return { ok: false, reason: 'invalid-json' };
  }
}

/**
 * Write temp file, fsync, keep the last known-good copy as .bak, then rename.
 * A crash at any point leaves either the old file or the new file intact.
 */
async function writeEnvelopeAtomic(filePath, schemaVersion, data) {
  const envelope = {
    schemaVersion,
    updatedAt: new Date().toISOString(),
    checksum: checksumOf(data),
    data,
  };
  const tmp = `${filePath}.tmp`;
  const handle = await fs.open(tmp, 'w');
  try {
    await handle.writeFile(JSON.stringify(envelope, null, 2), 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  // Only promote the current file to .bak if it is itself valid.
  const current = await readEnvelope(filePath);
  if (current.ok) await fs.copyFile(filePath, `${filePath}.bak`);
  await fs.rename(tmp, filePath);
}

/**
 * Load with recovery. Order: primary, then .bak. A corrupt primary is moved
 * aside (never deleted) and replaced by the good .bak.
 * Returns { data, schemaVersion, source: 'primary'|'backup'|'none', recovered, corrupt }.
 */
async function readWithRecovery(filePath) {
  const primary = await readEnvelope(filePath);
  if (primary.ok) {
    return { data: primary.envelope.data, schemaVersion: primary.envelope.schemaVersion, source: 'primary', recovered: false };
  }
  const bak = await readEnvelope(`${filePath}.bak`);
  if (bak.ok) {
    if (!primary.missing) {
      await fs.rename(filePath, `${filePath}.corrupt-${Date.now()}`).catch(() => {});
    }
    await fs.copyFile(`${filePath}.bak`, filePath);
    return { data: bak.envelope.data, schemaVersion: bak.envelope.schemaVersion, source: 'backup', recovered: true };
  }
  return { data: null, schemaVersion: null, source: 'none', recovered: false, corrupt: !primary.missing };
}

module.exports = { readEnvelope, writeEnvelopeAtomic, readWithRecovery, checksumOf };
