import type { AsyncPersistedStateDefinition, PersistedStateDefinition } from '../@types/hook'
import type { AsyncStorage, Storage } from '../@types/storage'
import isAsyncStorage from './is-async-storage'

/**
 * What a public definition is. It names no store, so a bundler can leave out the store of the kind a page does not use.
 * The public types are opaque, and only this module turns one into the other.
 */
type Definition =
  | { readonly kind: 'sync'; readonly storage: Storage; readonly entryKey: string }
  | { readonly kind: 'async'; readonly storage: AsyncStorage; readonly entryKey: string }

type AnyPublicDefinition = PersistedStateDefinition | AsyncPersistedStateDefinition

export function createDefinition(name: string, storage: Storage | AsyncStorage): AnyPublicDefinition {
  const entryKey = `persisted_state_hook:${name}`
  const definition: Definition = isAsyncStorage(storage)
    ? { kind: 'async', storage, entryKey }
    : { kind: 'sync', storage, entryKey }

  return definition as unknown as AnyPublicDefinition
}

export function toDefinition(value: AnyPublicDefinition, caller: string): Definition {
  const definition = value as unknown as Definition | null | undefined

  if (definition?.kind === 'sync' || definition?.kind === 'async') return definition

  throw new TypeError(
    `use-persisted-state: ${caller} got a value that is not a definition. Pass the result of definePersistedState(name, storage).`,
  )
}

const HOOKS = { sync: 'usePersistedState', async: 'useAsyncPersistedState' } as const

/** Returns the definition a hook got. It throws when the value is no definition, or belongs to the other hook. */
export function toDefinitionOfKind<Kind extends Definition['kind']>(
  value: AnyPublicDefinition,
  kind: Kind,
): Extract<Definition, { kind: Kind }> {
  const definition = toDefinition(value, HOOKS[kind])

  if (definition.kind !== kind) {
    throw new TypeError(
      `use-persisted-state: ${HOOKS[kind]} got a definition of the other kind of storage. Use ${HOOKS[definition.kind]} with it.`,
    )
  }

  return definition as Extract<Definition, { kind: Kind }>
}
