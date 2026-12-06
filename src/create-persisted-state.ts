import type { PersistedState } from './@types/hook'
import type { Storage } from './@types/storage'

import { bindSyncDefinition } from './utils/bind-definition'
import { createSyncDefinition } from './utils/sync-definition'

/**
 * Builds the hook and the clear function of a synchronous storage.
 *
 * @deprecated Use `definePersistedState` with `usePersistedState` and `clearPersistedState`. Removed in 4.0.0.
 * @throws {TypeError} From the hook's first read, when `storage` turns out to be asynchronous.
 */
export default function createPersistedState(storageKey: string, storage: Storage): [PersistedState, () => void] {
  return bindSyncDefinition(createSyncDefinition(storageKey, storage))
}
