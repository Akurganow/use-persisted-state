/** The state and setter of a synchronous storage; the setter writes before it returns. */
export type UsePersistedState<T> = [T, (value: T | ((previousState: T) => T)) => void]

/** The state, setter and loading status of an asynchronous storage. The setter resolves once the write has landed. */
export type UseAsyncPersistedState<T> = [
  value: T,
  setValue: (value: T | ((previousState: T) => T)) => Promise<void>,
  status: { readonly isLoading: boolean },
]

// Type-only, so no runtime value exists to compare: the brand keeps the two definitions apart for the compiler.
declare const definitionKind: unique symbol

/** What `definePersistedState` returns for a synchronous storage. Pass it to `usePersistedState`. */
export interface PersistedStateDefinition {
  readonly [definitionKind]: 'sync'
}

/** What `definePersistedState` returns for an asynchronous storage. Pass it to `useAsyncPersistedState`. */
export interface AsyncPersistedStateDefinition {
  readonly [definitionKind]: 'async'
}
