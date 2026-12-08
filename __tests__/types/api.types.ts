// Type-level checks, not a Vitest suite: `npm run typecheck` compiles this file, and a mismatch is a compile error.
import { useEffect } from 'react'

import createDefaultPersistedState, {
  clearPersistedState,
  createAsyncPersistedState,
  createPersistedState,
  definePersistedState,
  useAsyncPersistedState,
  usePersistedState,
} from '../../src'
import type { AsyncPersistedStateDefinition, AsyncStorage, PersistedStateDefinition, Storage } from '../../src'
import type { AsyncPersistedState, PersistedState } from '../../src/@types/hook'
import { local as asyncStorage } from '../../src/storages/browser-storage'
import syncStorage from '../../src/storages/local-storage'

type IsEqual<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false

// Compiles only when A and B are the same type; `void` and `Promise<void>` are told apart exactly.
declare function assertType<A, B>(...isEqual: IsEqual<A, B> extends true ? [] : [never]): void

const syncDefinition = definePersistedState('sync', syncStorage)
const asyncDefinition = definePersistedState('async', asyncStorage)

const [useSyncFactoryState] = createPersistedState('sync', syncStorage)
const [useAsyncFactoryState] = createAsyncPersistedState('async', asyncStorage)

// definePersistedState gives the definition that matches the adapter.
const checkedSyncDefinition: PersistedStateDefinition = syncDefinition
const checkedAsyncDefinition: AsyncPersistedStateDefinition = asyncDefinition

// @ts-expect-error a storage of one kind or the other is not enough: the kind must be known at the call
definePersistedState('x', syncStorage as Storage | AsyncStorage)

// @ts-expect-error a synchronous definition is not an asynchronous one
const syncAsAsync: AsyncPersistedStateDefinition = syncDefinition
// @ts-expect-error an asynchronous definition is not a synchronous one
const asyncAsSync: PersistedStateDefinition = asyncDefinition

export function useCheckedHooks(): void {
  // #1001: a lazy initial value gives the state of its result.
  const [lazySync] = usePersistedState(syncDefinition, 'k', () => 5)
  const [lazyAsync] = useAsyncPersistedState(asyncDefinition, 'k', () => 5)
  const [lazySyncFactory] = useSyncFactoryState('k', () => 5)
  const [lazyAsyncFactory] = useAsyncFactoryState('k', () => 5)

  assertType<typeof lazySync, number>()
  assertType<typeof lazyAsync, number>()
  assertType<typeof lazySyncFactory, number>()
  assertType<typeof lazyAsyncFactory, number>()

  // #1004: the synchronous setter returns void, the asynchronous one a promise.
  const [, setSync] = usePersistedState(syncDefinition, 'k', 0)
  const [, setAsync] = useAsyncPersistedState(asyncDefinition, 'k', 0)
  const [, setSyncFactory] = useSyncFactoryState('k', 0)
  const [, setAsyncFactory] = useAsyncFactoryState('k', 0)

  const syncResult = setSync(1)
  const asyncResult = setAsync(1)
  const syncFactoryResult = setSyncFactory(1)
  const asyncFactoryResult = setAsyncFactory(1)

  assertType<typeof syncResult, void>()
  assertType<typeof asyncResult, Promise<void>>()
  assertType<typeof syncFactoryResult, void>()
  assertType<typeof asyncFactoryResult, Promise<void>>()

  // @ts-expect-error a synchronous setter does not return a promise
  const syncPromise: Promise<void> = setSync(1)
  // @ts-expect-error a synchronous factory setter does not return a promise
  const syncFactoryPromise: Promise<void> = setSyncFactory(1)

  // An effect callback may return nothing or a cleanup function, so a setter that returned a promise would not compile.
  useEffect(() => setSync(1), [setSync])
  useEffect(() => setSyncFactory(1), [setSyncFactory])

  // @ts-expect-error a definition of an asynchronous storage does not fit the synchronous hook
  usePersistedState(asyncDefinition, 'k', 0)
  // @ts-expect-error a definition of a synchronous storage does not fit the asynchronous hook
  useAsyncPersistedState(syncDefinition, 'k', 0)

  void [
    lazySync,
    lazyAsync,
    lazySyncFactory,
    lazyAsyncFactory,
    syncResult,
    asyncResult,
    syncFactoryResult,
    asyncFactoryResult,
    syncPromise,
    syncFactoryPromise,
  ]
}

declare const condition: boolean

export function checkClear(): void {
  const syncCleared = clearPersistedState(syncDefinition)
  const asyncCleared = clearPersistedState(asyncDefinition)

  assertType<typeof syncCleared, void>()
  assertType<typeof asyncCleared, Promise<void>>()

  const unknownKindCleared = clearPersistedState(condition ? syncDefinition : asyncDefinition)

  assertType<typeof unknownKindCleared, void | Promise<void>>()

  // @ts-expect-error clearing a synchronous definition does not give a promise
  const syncPromise: Promise<void> = clearPersistedState(syncDefinition)

  void [syncCleared, asyncCleared, unknownKindCleared, syncPromise]
}

// The deprecated factories' clear functions, and the default export's overloads, match the kind of storage.
export function checkFactories(): void {
  const [, clearSyncFactory] = createPersistedState('sync', syncStorage)
  const [, clearAsyncFactory] = createAsyncPersistedState('async', asyncStorage)
  const [useDefaultSync, clearDefaultSync] = createDefaultPersistedState('sync', syncStorage)
  const [useDefaultAsync, clearDefaultAsync] = createDefaultPersistedState('async', asyncStorage)
  // The default export took an explicit type argument in 2.x.
  const explicit = createDefaultPersistedState<typeof syncStorage>('explicit', syncStorage)

  assertType<ReturnType<typeof clearSyncFactory>, void>()
  assertType<ReturnType<typeof clearAsyncFactory>, Promise<void>>()
  assertType<ReturnType<typeof clearDefaultSync>, void>()
  assertType<ReturnType<typeof clearDefaultAsync>, Promise<void>>()
  // The generic overload returns the union of both kinds' tuples, whatever `S` is.
  // 2.x returned one tuple with a `void | Promise<void>` clear, also whatever `S` was.
  assertType<typeof explicit, [PersistedState, () => void] | [AsyncPersistedState, () => Promise<void>]>()
  assertType<ReturnType<ReturnType<typeof useDefaultSync<number>>[1]>, void>()
  assertType<ReturnType<ReturnType<typeof useDefaultAsync<number>>[1]>, Promise<void>>()
}

void [checkedSyncDefinition, checkedAsyncDefinition, syncAsAsync, asyncAsSync]
