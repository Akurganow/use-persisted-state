import type { AsyncPersistedStateDefinition, PersistedStateDefinition } from '../@types/hook'

import type { AsyncDefinition } from './async-definition'
import type { SyncDefinition } from './sync-definition'

// The public definitions are opaque brands with no runtime value; these casts, and the `require` functions
// below, are the only places that turn one into the internal definition, or the reverse.

export function toPublicSyncDefinition(definition: SyncDefinition): PersistedStateDefinition {
  return definition as unknown as PersistedStateDefinition
}

export function toPublicAsyncDefinition(definition: AsyncDefinition): AsyncPersistedStateDefinition {
  return definition as unknown as AsyncPersistedStateDefinition
}

// Read before the hook calls anything, so a value that is no definition at all fails with the same message.
const readKind = (definition: unknown): unknown => (definition as { kind?: unknown } | null | undefined)?.kind

/** For a hook of a synchronous storage; the check is one field comparison, so it costs nothing per render. */
export function requireSyncDefinition(definition: PersistedStateDefinition): SyncDefinition {
  if (readKind(definition) !== 'sync') {
    throw new TypeError(
      'use-persisted-state: usePersistedState needs a definition of a synchronous storage from definePersistedState; for an asynchronous storage, use useAsyncPersistedState.',
    )
  }

  return definition as unknown as SyncDefinition
}

/** For a hook of an asynchronous storage; the check is one field comparison, so it costs nothing per render. */
export function requireAsyncDefinition(definition: AsyncPersistedStateDefinition): AsyncDefinition {
  if (readKind(definition) !== 'async') {
    throw new TypeError(
      'use-persisted-state: useAsyncPersistedState needs a definition of an asynchronous storage from definePersistedState; for a synchronous storage, use usePersistedState.',
    )
  }

  return definition as unknown as AsyncDefinition
}

/** For `clearPersistedState`, which takes either kind, so the check cannot name one. */
export function requireDefinition(
  definition: PersistedStateDefinition | AsyncPersistedStateDefinition,
): SyncDefinition | AsyncDefinition {
  const kind = readKind(definition)

  if (kind !== 'sync' && kind !== 'async') {
    throw new TypeError('use-persisted-state: clearPersistedState needs a definition from definePersistedState.')
  }

  return definition as unknown as SyncDefinition | AsyncDefinition
}
