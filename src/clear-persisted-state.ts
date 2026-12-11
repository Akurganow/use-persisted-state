import type { AsyncPersistedStateDefinition, PersistedStateDefinition } from './@types/hook'

import { buildAsyncDefinitionOnce } from './utils/async-definition'
import { requireDeclaration } from './utils/definition'
import { buildSyncDefinitionOnce } from './utils/sync-definition'

/**
 * Removes the entry that holds every key of a synchronous definition, whether or not the entry holds something. Hooks
 * that use the definition reset to their initial values. Unless the last change the definition passed to them was a
 * value, the call reads the entry first. When that read finds no entry, the hooks reset only if a value reaches them
 * before the removal lands.
 *
 * @param definition What `definePersistedState` returned for a synchronous storage.
 * @throws {TypeError} When `definition` is not from `definePersistedState`.
 * @throws {TypeError} When the storage's `get` returns a promise, before anything is removed.
 * @throws {TypeError} When the storage's `remove` returns a promise. The removal was still issued.
 * @throws What the storage's `get` throws, and then nothing is removed, or what its `remove` throws.
 * @throws What the definition's hooks throw while they reset, after the removal has landed. The call throws it when
 * the definition delivers the removal itself. A storage that reports the removal passes it on only if it rethrows its
 * listeners' errors, as the bundled web storage adapters do, together with what their other listeners throw. One
 * error arrives as it is, several as an `AggregateError`, nested as `docs/storage-api.md` describes.
 * @throws Inside a change listener of a bundled web storage adapter, only what the definition's hooks throw while
 * they reset. The call that started that delivery throws the other listeners' errors.
 */
export default function clearPersistedState(definition: PersistedStateDefinition): void
/**
 * Removes the entry that holds every key of an asynchronous definition. The removal joins the queue of
 * writes, so a write queued before it cannot restore what it removed. Hooks reset as for a synchronous definition.
 * Unless the last change the definition passed to them was a value, the call reads the entry first.
 *
 * @param definition What `definePersistedState` returned for an asynchronous storage.
 * @returns A promise that resolves once the removal has landed. It rejects when the read before the removal fails,
 * and then nothing is removed, or when the removal fails. It also rejects, after the removal has landed, with what a
 * hook threw while it reset, when the definition delivered the removal itself.
 * @throws {TypeError} When `definition` is not from `definePersistedState`.
 */
export default function clearPersistedState(definition: AsyncPersistedStateDefinition): Promise<void>
/**
 * Removes the entry that holds every key of a definition of either kind. It serves a caller that chose the
 * definition by a condition.
 *
 * @param definition What `definePersistedState` returned, for either kind of storage.
 * @returns Nothing for a synchronous definition. For an asynchronous one, the promise the asynchronous overload
 * describes.
 * @throws {TypeError} When `definition` is not from `definePersistedState`.
 * @throws For a synchronous definition, what the synchronous overload lists.
 */
export default function clearPersistedState(
  definition: PersistedStateDefinition | AsyncPersistedStateDefinition,
): void | Promise<void>
export default function clearPersistedState(
  definition: PersistedStateDefinition | AsyncPersistedStateDefinition,
): void | Promise<void> {
  const declaration = requireDeclaration(definition)

  return declaration.kind === 'sync'
    ? buildSyncDefinitionOnce(declaration).clear()
    : buildAsyncDefinitionOnce(declaration).clear()
}
