import type { AsyncPersistedState } from './@types/hook'
import type { AsyncStorage } from './@types/storage'

import { createAsyncDefinition } from './utils/async-definition'
import { KEY_ONLY_VISIT_SCOPE, toPublicAsyncDefinition } from './utils/definition'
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
  const definition = createAsyncDefinition(name, storage, KEY_ONLY_VISIT_SCOPE)
  const publicDefinition = toPublicAsyncDefinition(definition)
  // biome-ignore lint/correctness/noComponentHookFactories: the deprecated API returns a hook; removed in 4.0.0 (#1018)
  const useBoundAsyncPersistedState: AsyncPersistedState = (key, initialValue) =>
    useAsyncPersistedState(publicDefinition, key, initialValue)

  return [useBoundAsyncPersistedState, definition.clear]
}
