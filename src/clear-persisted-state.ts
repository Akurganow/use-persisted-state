import type { AsyncPersistedStateDefinition, PersistedStateDefinition } from './@types/hook'
import { getAsyncStore } from './utils/async-store'
import { toDefinition } from './utils/definition'
import { getSyncStore } from './utils/sync-store'

/**
 * Removes the entry that holds every key of a definition. Its hooks then show their initial values.
 *
 * @param definition What `definePersistedState` returned for a synchronous storage.
 * @throws {TypeError} When `definition` is not from `definePersistedState`.
 * @throws What the storage's `remove` throws, or what its `get` throws when the clear reads the entry again after the
 * removal.
 */
export default function clearPersistedState(definition: PersistedStateDefinition): void
/**
 * Removes the entry that holds every key of a definition. Its hooks then show their initial values. The removal waits
 * for the writes that were started before it.
 *
 * @param definition What `definePersistedState` returned for an asynchronous storage.
 * @returns A promise that resolves once the entry is removed, and rejects when the removal fails.
 * @throws {TypeError} When `definition` is not from `definePersistedState`.
 */
export default function clearPersistedState(definition: AsyncPersistedStateDefinition): Promise<void>
/**
 * Removes the entry of a definition of either kind, for a caller that chose the definition by a condition.
 *
 * @returns Nothing for a synchronous definition, and a promise for an asynchronous one.
 */
export default function clearPersistedState(
  definition: PersistedStateDefinition | AsyncPersistedStateDefinition,
): void | Promise<void>
export default function clearPersistedState(
  definition: PersistedStateDefinition | AsyncPersistedStateDefinition,
): void | Promise<void> {
  const target = toDefinition(definition, 'clearPersistedState')

  return target.kind === 'sync' ? getSyncStore(target).clear() : getAsyncStore(target).clear()
}
