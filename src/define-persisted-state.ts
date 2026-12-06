import type { AsyncPersistedStateDefinition, PersistedStateDefinition } from './@types/hook'
import type { AsyncStorage, Storage } from './@types/storage'

import { createAsyncDefinition } from './utils/async-definition'
import { toPublicAsyncDefinition, toPublicSyncDefinition } from './utils/definition'
import isAsyncStorage from './utils/is-async-storage'
import { createSyncDefinition } from './utils/sync-definition'

/**
 * Binds a name to a synchronous storage. Pass the result to `usePersistedState` and to `clearPersistedState`.
 *
 * Call it once, at module scope. The result must keep its identity: a new definition on every render
 * renews the storage subscription on every render and starts a separate queue of writes.
 *
 * It tells the two kinds of storage apart by reading `get('')` once. Only a `get` declared `async` avoids
 * that read, so a synchronous storage always gets it.
 */
export default function definePersistedState(name: string, storage: Storage): PersistedStateDefinition
/**
 * Binds a name to an asynchronous storage. Pass the result to `useAsyncPersistedState` and to `clearPersistedState`.
 *
 * Call it once, at module scope. The result must keep its identity: a new definition on every render
 * renews the storage subscription on every render and starts a separate queue of writes.
 *
 * It tells the two kinds of storage apart by reading `get('')` once. Only a `get` declared `async` avoids
 * that read, so a synchronous storage always gets it.
 */
export default function definePersistedState(name: string, storage: AsyncStorage): AsyncPersistedStateDefinition
export default function definePersistedState(
  name: string,
  storage: Storage | AsyncStorage,
): PersistedStateDefinition | AsyncPersistedStateDefinition {
  if (isAsyncStorage(storage)) {
    return toPublicAsyncDefinition(createAsyncDefinition(name, storage))
  }

  return toPublicSyncDefinition(createSyncDefinition(name, storage))
}
