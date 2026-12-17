#!/usr/bin/env node
'use strict';
// One-time: creates extension/key.json holding the extension's PUBLIC key and the ID derived from it.
// A fixed public key in the manifest gives the extension the same ID on every computer, which is what lets the
// native-messaging registration name exactly one allowed extension. The private key is discarded: it is only
// needed to publish to a store, and stores assign their own key.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function extensionIdFromPublicKey(spkiDer) {
  const hex = crypto.createHash('sha256').update(spkiDer).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode('a'.charCodeAt(0) + parseInt(c, 16))).join('');
}

if (require.main === module) {
  const file = path.join(__dirname, '..', 'extension', 'key.json');
  if (fs.existsSync(file)) { console.log('extension/key.json already exists; leaving it alone.'); process.exit(0); }
  const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const der = publicKey.export({ type: 'spki', format: 'der' });
  fs.writeFileSync(file, JSON.stringify({ publicKey: der.toString('base64'), id: extensionIdFromPublicKey(der) }, null, 2) + '\n');
  console.log('Wrote', file);
}
module.exports = { extensionIdFromPublicKey };
