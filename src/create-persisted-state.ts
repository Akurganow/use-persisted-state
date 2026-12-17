import type { PersistedState } from './@types/hook'
import type { Storage } from './@types/storage'

import { FACTORY_VISIT_STORAGE, toPublicSyncDefinition } from './utils/definition'
import { createSyncDefinition } from './utils/sync-definition'
import usePersistedState from './use-persisted-state'

/**
 * Builds the hook and the clear function of a synchronous storage.
 *
 * @deprecated Use `definePersistedState` with `usePersistedState` and `clearPersistedState`. Removed in 4.0.0.
 * @throws {TypeError} From the hook's first read when `get` returns a promise. The clear function throws as
 * `clearPersistedState` does for a synchronous definition.
 */
export default function createPersistedState(name: string, storage: Storage): [PersistedState, () => void] {
  const definition = createSyncDefinition(name, storage, FACTORY_VISIT_STORAGE)
  // Prebuilt with the factory's scope, which the declaration does not record, so the hook never builds its own.
  const publicDefinition = toPublicSyncDefinition({ kind: 'sync', name, storage, built: definition })
  // biome-ignore lint/correctness/noComponentHookFactories: the deprecated API returns a hook; removed in 4.0.0 (#1018)
  const useBoundPersistedState: PersistedState = (key, initialValue) =>
    usePersistedState(publicDefinition, key, initialValue)

  return [useBoundPersistedState, definition.clear]
}
