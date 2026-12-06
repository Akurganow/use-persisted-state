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

// Each check is one field comparison per render. The kind is read before anything is called, so a value that is
// no definition at all fails with a message of its own.
const readKind = (definition: unknown): unknown => (definition as { kind?: unknown } | null | undefined)?.kind

/** For a hook of a synchronous storage. */
export function requireSyncDefinition(definition: PersistedStateDefinition): SyncDefinition {
  const kind = readKind(definition)

  if (kind !== 'sync') {
    throw new TypeError(
      kind === 'async'
        ? 'use-persisted-state: usePersistedState got a definition of an asynchronous storage. Use useAsyncPersistedState with it.'
        : 'use-persisted-state: usePersistedState got no definition from definePersistedState.',
    )
  }

  return definition as unknown as SyncDefinition
}

/** For a hook of an asynchronous storage. */
export function requireAsyncDefinition(definition: AsyncPersistedStateDefinition): AsyncDefinition {
  const kind = readKind(definition)

  if (kind !== 'async') {
    throw new TypeError(
      kind === 'sync'
        ? 'use-persisted-state: useAsyncPersistedState got a definition of a synchronous storage. Use usePersistedState with it. If the storage is asynchronous, declare its get async, so definePersistedState detects it.'
        : 'use-persisted-state: useAsyncPersistedState got no definition from definePersistedState.',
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
    throw new TypeError('use-persisted-state: clearPersistedState got no definition from definePersistedState.')
  }

  return definition as unknown as SyncDefinition | AsyncDefinition
}
