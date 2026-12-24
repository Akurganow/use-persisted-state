// Type-level aliases of the build output rather than restated signatures: a
// copy keeps compiling after src changes and hands ESM consumers stale types
// while CJS consumers get the current ones.
export {
  definePersistedState,
  usePersistedState,
  useAsyncPersistedState,
  clearPersistedState,
} from '../lib/index.js'
export type {
  AsyncPersistedStateDefinition,
  AsyncStorage,
  PersistedStateDefinition,
  Storage,
  StorageChange,
  StorageChangeEvent,
  StorageChangeListener,
  UseAsyncPersistedState,
  UsePersistedState,
} from '../lib/index.js'
