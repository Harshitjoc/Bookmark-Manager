'use strict';
const key = require('../../../extension/key.json');
const store = require('../../../extension/store.json');

const ID = /^[a-p]{32}$/;
// The extension's own ID (from its built-in key) plus the IDs the browser stores assign after publishing.
const CHROMIUM_IDS = [...new Set([key.id, ...Object.values(store.ids || {})].filter((x) => typeof x === 'string' && ID.test(x)))];

module.exports = {
  // Chrome's rules: lowercase letters, digits, underscores and dots only.
  HOST_NAME: 'com.bookmarkmanager.host',
  HOST_DESCRIPTION: 'Bookmark Manager companion (talks only to the desktop app on this computer)',
  FIREFOX_ID: 'bookmarkmanager@local.invalid',
  CHROMIUM_ID: key.id,
  CHROMIUM_IDS,
};
