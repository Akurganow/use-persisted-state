import type { AsyncPersistedStateDefinition, PersistedStateDefinition } from '../@types/hook'
import type { AsyncStorage, Storage } from '../@types/storage'

import type { AsyncDefinition } from './async-definition'
import type { SyncDefinition } from './sync-definition'

/**
 * What tells one visit from another besides the key. A hook starts a new visit when `visitStorage` or `visitEntry`
 * changes. `visitStorage` is the definition's storage and `visitEntry` is its entry key. The names say that both
 * fields only identify. Nothing reads or writes storage through them.
 */
export interface VisitScope {
  readonly visitStorage: unknown
  readonly visitEntry: string
}

export function toEntryKey(name: string): string {
  return `persisted_state_hook:${name}`
}

/**
 * A declaration is the runtime object behind a public definition of a synchronous storage. `definePersistedState`
 * leaves `built` empty, so it loads the code of neither kind. The first hook or `clearPersistedState` call on the
 * definition fills `built`, and every later one uses what is there. So the hooks and `clearPersistedState` share one
 * listener registry. A hook that already has an internal definition of the same storage and name puts that one into an
 * empty `built`, as `useSyncDefinition` explains. Otherwise a new one is built.
 */
export interface SyncDeclaration {
  readonly kind: 'sync'
  readonly name: string
  readonly storage: Storage
  built: SyncDefinition | undefined
}

/**
 * As {@link SyncDeclaration}, for an asynchronous storage. An empty `built` always gets a new internal definition,
 * whose write queue the hooks and `clearPersistedState` share too. `createAsyncPersistedState` fills `built` at once.
 */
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
