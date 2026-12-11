// The deprecated factory that detects the kind lives in its own module. The ES module wrapper then reaches it without
// loading this file, which loads every other module of the package.
export { default } from './create-persisted-state-of-either-kind'
export { default as definePersistedState } from './define-persisted-state'
export { default as usePersistedState } from './use-persisted-state'
export { default as useAsyncPersistedState } from './use-async-persisted-state'
export { default as clearPersistedState } from './clear-persisted-state'
export { default as createPersistedState } from './create-persisted-state'
export { default as createAsyncPersistedState } from './create-async-persisted-state'

// The public signatures name these types, so a consumer writing an adapter can name them from the entry point.
export type { AsyncStorage, Storage, StorageChange, StorageChangeEvent, StorageChangeListener } from './@types/storage'
export type {
  AsyncPersistedStateDefinition,
  PersistedState,
  PersistedStateDefinition,
  UseAsyncPersistedState,
  UsePersistedState,
} from './@types/hook'
