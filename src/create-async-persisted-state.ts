import type { AsyncPersistedState } from './@types/hook'
import type { AsyncStorage } from './@types/storage'

import { createAsyncDefinition } from './utils/async-definition'
import { FACTORY_VISIT_STORAGE, toPublicAsyncDefinition } from './utils/definition'
import useAsyncPersistedState from './use-async-persisted-state'

/**
 * Builds the hook and the clear function of an asynchronous storage.
 *
 * @deprecated Use `definePersistedState` with `useAsyncPersistedState` and `clearPersistedState`. Removed in 4.0.0.
 */
export default function createAsyncPersistedState<S extends AsyncStorage>(
  name: string,
  storage: S,
): [AsyncPersistedState, () => Promise<void>] {
  const definition = createAsyncDefinition(name, storage, FACTORY_VISIT_STORAGE)
  // Prebuilt with the factory's scope, which the declaration does not record, so the hook never builds its own.
  const publicDefinition = toPublicAsyncDefinition({ kind: 'async', name, storage, built: definition })
  // biome-ignore lint/correctness/noComponentHookFactories: the deprecated API returns a hook; removed in 4.0.0 (#1018)
  const useBoundAsyncPersistedState: AsyncPersistedState = (key, initialValue) =>
    useAsyncPersistedState(publicDefinition, key, initialValue)

  return [useBoundAsyncPersistedState, definition.clear]
}
