// Interop bridge for index.mjs. It must stay without an `__esModule` marker:
// a default import of an unflagged CommonJS module yields `module.exports`
// under every convention, which a default import of the flagged build does not.
module.exports = { exports: require('../lib/index.js') }
