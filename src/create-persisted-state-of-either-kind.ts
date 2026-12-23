import createSyncPersistedState from './create-persisted-state'
import createAsyncPersistedState from './create-async-persisted-state'

import isAsyncStorage from './utils/is-async-storage'

import type { Storage, AsyncStorage } from './@types/storage'
import type { AsyncPersistedState, PersistedState } from './@types/hook'

/**
 * Builds the hook and the clear function of a synchronous storage, detecting its kind once.
 *
 * Call it once, at module scope. A factory called on every render builds a new hook each time.
 * A storage object created on every render makes the hook throw "Maximum update depth exceeded" on its next render,
 * or at mount under StrictMode.
 *
 * @deprecated Use `definePersistedState` with `usePersistedState` and `clearPersistedState`. Removed in 4.0.0.
 */
export default function createPersistedStateOfEitherKind(name: string, storage: Storage): [PersistedState, () => void]
/**
 * Builds the hook and the clear function of an asynchronous storage, detecting its kind once.
 *
 * Call it once, at module scope. A factory called on every render builds a new hook and a new queue of writes
 * each time.
 * A storage object created on every render makes the hook throw "Maximum update depth exceeded" on its next render,
 * or at mount under StrictMode.
 *
 * @deprecated Use `definePersistedState` with `useAsyncPersistedState` and `clearPersistedState`. Removed in 4.0.0.
 */
export default function createPersistedStateOfEitherKind(
  name: string,
  storage: AsyncStorage,
): [AsyncPersistedState, () => Promise<void>]
/**
 * Builds the hook and the clear function of a storage, detecting its kind once.
 *
 * Call it once, at module scope. A factory called on every render builds a new hook each time, and for an
 * asynchronous storage a new queue of writes.
 * A storage object created on every render makes the hook throw "Maximum update depth exceeded" on its next render,
 * or at mount under StrictMode.
 *
 * @typeParam S - Keeps 2.x calls that pass an explicit type argument compiling. As in 2.x, the return type does
 * not depend on `S`.
 *
 * @deprecated Use `definePersistedState` with `usePersistedState` or `useAsyncPersistedState`, and
 * `clearPersistedState`. Removed in 4.0.0.
 */
export default function createPersistedStateOfEitherKind<S extends Storage | AsyncStorage>(
  name: string,
  storage: S,
): [PersistedState, () => void] | [AsyncPersistedState, () => Promise<void>]
export default function createPersistedStateOfEitherKind(
  name: string,
  storage: Storage | AsyncStorage,
): [PersistedState, () => void] | [AsyncPersistedState, () => Promise<void>] {
  if (isAsyncStorage(storage)) {
    return createAsyncPersistedState(name, storage)
  }

  return createSyncPersistedState(name, storage)
}
