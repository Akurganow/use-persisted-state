// Type-level checks, not a Vitest suite: `npm run typecheck` compiles this file, and a mismatch is a compile error.
import { useEffect } from 'react'

import { clearPersistedState, definePersistedState, useAsyncPersistedState, usePersistedState } from '../../src'
import type { AsyncPersistedStateDefinition, AsyncStorage, PersistedStateDefinition, Storage } from '../../src'
import { local as asyncStorage } from '../../src/storages/browser-storage'
import syncStorage from '../../src/storages/local-storage'

type IsEqual<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false

// Compiles only when A and B are the same type; `void` and `Promise<void>` are told apart exactly.
declare function assertType<A, B>(...isEqual: IsEqual<A, B> extends true ? [] : [never]): void

const syncDefinition = definePersistedState('sync', syncStorage)
const asyncDefinition = definePersistedState('async', asyncStorage)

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

  assertType<typeof lazySync, number>()
  assertType<typeof lazyAsync, number>()

  // #1004: the synchronous setter returns void, the asynchronous one a promise.
  const [, setSync] = usePersistedState(syncDefinition, 'k', 0)
  const [, setAsync, status] = useAsyncPersistedState(asyncDefinition, 'k', 0)

  const syncResult = setSync(1)
  const asyncResult = setAsync(1)

  assertType<typeof syncResult, void>()
  assertType<typeof asyncResult, Promise<void>>()
  assertType<typeof status.isLoading, boolean>()

  // @ts-expect-error a synchronous setter does not return a promise
  const syncPromise: Promise<void> = setSync(1)

  // An effect callback may return nothing or a cleanup function, so a setter that returned a promise would not compile.
  useEffect(() => setSync(1), [setSync])

  // @ts-expect-error a definition of an asynchronous storage does not fit the synchronous hook
  usePersistedState(asyncDefinition, 'k', 0)
  // @ts-expect-error a definition of a synchronous storage does not fit the asynchronous hook
  useAsyncPersistedState(syncDefinition, 'k', 0)

  void [lazySync, lazyAsync, syncResult, asyncResult, syncPromise]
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

void [checkedSyncDefinition, checkedAsyncDefinition, syncAsAsync, asyncAsSync]
