// Type-level aliases of the build output rather than restated signatures: a
// copy keeps compiling after src changes and hands ESM consumers stale types
// while CJS consumers get the current ones.
//
// The default goes through `import … = require`, which reads the build as CommonJS
// under every `moduleResolution` that reaches this file. `export { default } from`
// would name the whole `module.exports` under `node16` and `nodenext`, while
// index.mjs exports the function.
import build = require('../lib/index.js')

export default build.default
export {
  definePersistedState,
  usePersistedState,
  useAsyncPersistedState,
  clearPersistedState,
  createPersistedState,
  createAsyncPersistedState,
} from '../lib/index.js'
export type {
  AsyncPersistedStateDefinition,
  AsyncStorage,
  PersistedState,
  PersistedStateDefinition,
  Storage,
  StorageChange,
  StorageChangeEvent,
  StorageChangeListener,
  UseAsyncPersistedState,
  UsePersistedState,
} from '../lib/index.js'
