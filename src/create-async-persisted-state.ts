import type { AsyncPersistedState } from './@types/hook'
import type { AsyncStorage } from './@types/storage'

import { createAsyncDefinition } from './utils/async-definition'
import { bindAsyncDefinition } from './utils/bind-definition'

/**
 * Builds the hook and the clear function of an asynchronous storage.
 *
 * @deprecated Use `definePersistedState` with `useAsyncPersistedState` and `clearPersistedState`. Removed in 4.0.0.
 */
export default function createAsyncPersistedState<S extends AsyncStorage>(
  storageKey: string,
  storage: S,
): [AsyncPersistedState, () => Promise<void>] {
  return bindAsyncDefinition(createAsyncDefinition(storageKey, storage))
}
