// Interop bridge for browser-storage.mjs. docs/packaging.md describes the form of this bridge,
// and why the bridge carries no `__esModule` marker.
module.exports = { exports: require('../../lib/storages/browser-storage.js') }
