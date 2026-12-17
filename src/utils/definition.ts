import type { AsyncPersistedStateDefinition, PersistedStateDefinition } from '../@types/hook'
import type { AsyncStorage, Storage } from '../@types/storage'

import type { AsyncDefinition } from './async-definition'
import type { SyncDefinition } from './sync-definition'

/**
 * What tells one visit from another besides the key. A hook starts a new visit when the storage or the entry
 * changes. The names differ from the declaration's `storage` and the definition's `entryKey` because `visitStorage`
 * and `visitEntry` only identify.
 */
export interface VisitScope {
  readonly visitStorage: unknown
  readonly visitEntry: string
}

/**
 * The scope of a definition from a deprecated factory, which tells visits apart by key alone, as in 2.x.
 * A factory called during render often gets a storage built during render, and a scope holding it never settles.
 */
export const KEY_ONLY_VISIT_SCOPE: VisitScope = { visitStorage: undefined, visitEntry: '' }

export function toEntryKey(name: string): string {
  return `persisted_state_hook:${name}`
}

/**
 * A declaration is the runtime object behind a public definition of a synchronous storage. `definePersistedState`
 * leaves `built` empty, so it loads the code of neither kind. The first hook or `clearPersistedState` call on the
 * definition builds the internal definition into `built`. So the hooks and `clearPersistedState` share one write queue
 * and one listener registry per definition. A deprecated factory makes its declaration with `built` already set.
 */
export interface SyncDeclaration {
  readonly kind: 'sync'
  readonly name: string
  readonly storage: Storage
  built: SyncDefinition | undefined
}

/** As {@link SyncDeclaration}, for an asynchronous storage. */
export interface AsyncDeclaration {
  readonly kind: 'async'
  readonly name: string
  readonly storage: AsyncStorage
  built: AsyncDefinition | undefined
}

// The public definition types are opaque brands, and a declaration is the object behind one. These casts and the
// `require` functions, here and in the two definition modules, are the only places that turn one into the other.

export function toPublicSyncDefinition(declaration: SyncDeclaration): PersistedStateDefinition {
  return declaration as unknown as PersistedStateDefinition
}

export function toPublicAsyncDefinition(declaration: AsyncDeclaration): AsyncPersistedStateDefinition {
  return declaration as unknown as AsyncPersistedStateDefinition
}

// A kind check reads one field per render. It reads the kind before it calls anything, so a value that is not a
// definition at all fails with a message of its own.
export const readKind = (definition: unknown): unknown => (definition as { kind?: unknown } | null | undefined)?.kind

/** For `clearPersistedState`, which takes either kind, so the check cannot name one. */
export function requireDeclaration(
  definition: PersistedStateDefinition | AsyncPersistedStateDefinition,
): SyncDeclaration | AsyncDeclaration {
  const kind = readKind(definition)

  if (kind !== 'sync' && kind !== 'async') {
    throw new TypeError(
      'use-persisted-state: clearPersistedState got a value that is not a definition. Pass the result of definePersistedState(name, storage).',
    )
  }

  return definition as unknown as SyncDeclaration | AsyncDeclaration
}
