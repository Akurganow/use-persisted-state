import type { AsyncPersistedState, PersistedState } from '../@types/hook'

import usePersistedState from '../use-persisted-state'
import useAsyncPersistedState from '../use-async-persisted-state'

import type { AsyncDefinition } from './async-definition'
import { toPublicAsyncDefinition, toPublicSyncDefinition } from './definition'
import type { SyncDefinition } from './sync-definition'

// Both turn a definition into the `[hook, clear]` pair of the deprecated factories. Each hook is a real
// hook: it calls the module-level one.

export function bindSyncDefinition(definition: SyncDefinition): [PersistedState, () => void] {
  const publicDefinition = toPublicSyncDefinition(definition)
  const useBoundPersistedState: PersistedState = (key, initialValue) =>
    usePersistedState(publicDefinition, key, initialValue)

  return [useBoundPersistedState, definition.clear]
}

export function bindAsyncDefinition(definition: AsyncDefinition): [AsyncPersistedState, () => Promise<void>] {
  const publicDefinition = toPublicAsyncDefinition(definition)
  const useBoundAsyncPersistedState: AsyncPersistedState = (key, initialValue) =>
    useAsyncPersistedState(publicDefinition, key, initialValue)

  return [useBoundAsyncPersistedState, definition.clear]
}
