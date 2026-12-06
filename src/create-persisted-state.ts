import type { PersistedState } from './@types/hook'
import type { Storage } from './@types/storage'

import { toPublicSyncDefinition } from './utils/definition'
import { createSyncDefinition } from './utils/sync-definition'
import usePersistedState from './use-persisted-state'

/**
 * Builds the hook and the clear function of a synchronous storage.
 *
 * @deprecated Use `definePersistedState` with `usePersistedState` and `clearPersistedState`. Removed in 4.0.0.
 * @throws {TypeError} From the hook's first read, when `storage` turns out to be asynchronous.
 */
export default function createPersistedState(storageKey: string, storage: Storage): [PersistedState, () => void] {
  const definition = createSyncDefinition(storageKey, storage)
  const publicDefinition = toPublicSyncDefinition(definition)
  const useBoundPersistedState: PersistedState = (key, initialValue) =>
    usePersistedState(publicDefinition, key, initialValue)

  return [useBoundPersistedState, definition.clear]
}
