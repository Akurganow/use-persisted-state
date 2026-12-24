// The default goes through `import … = require`, which reads the build as CommonJS under every `moduleResolution` that
// reaches this file. `export { default } from` would name the whole `module.exports` under `node16` and `nodenext`,
// while the wrapper exports the adapter.
import build = require('../../lib/storages/session-storage.js')

export default build.default
