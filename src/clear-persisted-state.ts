import type { AsyncPersistedStateDefinition, PersistedStateDefinition } from './@types/hook'

import { requireDefinition } from './utils/definition'

/**
 * Removes the entry that holds every key of a synchronous definition.
 *
 * @param definition What `definePersistedState` returned for a synchronous storage.
 * @throws {TypeError} When `definition` is not from `definePersistedState`.
 * @throws {TypeError} When the storage's `remove` returns a promise. The removal was still issued.
 * @throws What the storage's `remove` throws. A bundled web storage adapter throws only after every change listener
 * has run: one listener error as it is, several as an `AggregateError`. Called inside a change listener of the same
 * storage, it throws none of those listener errors: the call that started the delivery throws them.
 */
export default function clearPersistedState(definition: PersistedStateDefinition): void
/**
 * Removes the entry that holds every key of an asynchronous definition. The removal joins the queue of
 * writes, so a write queued before it cannot restore what it removed.
 *
 * @param definition What `definePersistedState` returned for an asynchronous storage.
 * @returns A promise that resolves once the removal has landed.
 * @throws {TypeError} When `definition` is not from `definePersistedState`.
 */
export default function clearPersistedState(definition: AsyncPersistedStateDefinition): Promise<void>
/**
 * Removes the entry that holds every key of a definition of either kind. It serves a caller that chose the
 * definition by a condition.
 *
 * @param definition What `definePersistedState` returned, for either kind of storage.
 * @returns Nothing for a synchronous definition. For an asynchronous one, a promise that resolves once the removal
 * has landed.
 * @throws {TypeError} When `definition` is not from `definePersistedState`.
 * @throws {TypeError} When a synchronous storage's `remove` returns a promise. The removal was still issued.
 * @throws What a synchronous storage's `remove` throws. A bundled web storage adapter throws only after every change
 * listener has run: one listener error as it is, several as an `AggregateError`. Called inside a change listener of the
 * same storage, it throws none of those listener errors: the call that started the delivery throws them.
 */
export default function clearPersistedState(
  definition: PersistedStateDefinition | AsyncPersistedStateDefinition,
): void | Promise<void>
export default function clearPersistedState(
  definition: PersistedStateDefinition | AsyncPersistedStateDefinition,
): void | Promise<void> {
  return requireDefinition(definition).clear()
}
