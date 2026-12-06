// Type-level aliases of the build output rather than restated signatures: a
// copy keeps compiling after src changes and hands ESM consumers stale types
// while CJS consumers get the current ones.
export {
  default,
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
