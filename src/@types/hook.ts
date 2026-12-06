/** The state and setter of a synchronous storage; the setter writes before it returns. */
export type UsePersistedState<T> = [T, (value: T | ((previousState: T) => T)) => void]

/** The state and setter of an asynchronous storage; the setter resolves once the write has landed. */
export type UseAsyncPersistedState<T> = [T, (value: T | ((previousState: T) => T)) => Promise<void>]

/**
 * The hook that the `createPersistedState` factory returns for a synchronous storage.
 *
 * @deprecated Use {@link PersistedStateDefinition} with `usePersistedState`. Removed in 4.0.0.
 */
export type PersistedState = <T>(key: string, initialValue: T | (() => T)) => UsePersistedState<T>

/**
 * The hook that the `createAsyncPersistedState` factory returns.
 *
 * @deprecated Use {@link AsyncPersistedStateDefinition} with `useAsyncPersistedState`. Removed in 4.0.0.
 */
export type AsyncPersistedState = <T>(key: string, initialValue: T | (() => T)) => UseAsyncPersistedState<T>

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
