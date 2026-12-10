import type React from 'react'
import isFunction from '@plq/is/is-function'
import isPromise from '@plq/is/is-promise'

import type { Storage, StorageChangeEvent } from '../@types/storage'

import { toEntryKey, type VisitScope } from './definition'
import type { KeyRecord, Rollback, UnscopedKeyRecord } from './use-key-record-state'
import getNewItem from './get-new-item'
import { readPersistedValue, resolveStoredUpdate } from './get-persisted-value'
import { createEntryParser, type ParseEntry } from './parse-persisted-entry'
import { createEntryFeed } from './entry-feed'

interface SyncPersistence {
  persist: <T>(target: KeyRecord<T>, value: T) => void
  persistUncommitted: <T>(record: KeyRecord<T>, newState: React.SetStateAction<T>) => void
  resolveFromStorage: <T>(target: KeyRecord<T>, newState: React.SetStateAction<T>) => T
  afterFailedWrite: <T>(target: KeyRecord<T>, writeError: unknown, rollback: Rollback<T>) => never
}

/** What the hooks and `clear` need of a synchronous storage; built once, so its identity stays fixed. */
export interface SyncDefinition {
  readonly kind: 'sync'
  readonly entryKey: string
  readonly storage: Storage
  readonly visitScope: VisitScope
  readonly readEntry: () => string | undefined
  readonly parseEntry: ParseEntry
  /** The definition's own writes and removals, and the backend's reports of its entry, for its hooks. */
  readonly changes: StorageChangeEvent
  readonly createKeyRecord: <T>(key: string, initialValue: T | (() => T)) => UnscopedKeyRecord<KeyRecord<T>>
  readonly persistence: SyncPersistence
  readonly clear: () => void
}

/**
 * Claims the promise a method returned, since nothing awaits it and an unclaimed rejection would surface as an
 * uncaught error, then throws. Read as synchronous, an asynchronous storage's entry looks empty and the next
 * write would drop the entry's other keys, and a removal's failure would go unseen.
 */
function throwAsynchronousStorage(method: 'get' | 'remove', promise: PromiseLike<unknown>): never {
  promise.then(undefined, () => undefined)

  throw new TypeError(
    `use-persisted-state: the storage's ${method} returned a promise, so the storage is asynchronous. Use definePersistedState with useAsyncPersistedState, or the deprecated createAsyncPersistedState. If the storage was passed to definePersistedState, declare its get async, so it is detected.`,
  )
}

export function createSyncDefinition(name: string, storage: Storage, scopeOverride?: VisitScope): SyncDefinition {
  const entryKey = toEntryKey(name)
  const visitScope = scopeOverride ?? { visitStorage: storage, visitEntry: entryKey }
  // Every write goes through this feed. A definition made during render renews the hook's subscription to the feed of
  // that render's definition, whose persistence the setter then uses too.
  const feed = createEntryFeed(storage, entryKey)

  // One parser per definition, so the hooks that share the entry parse it once. Hooks read it from the definition,
  // beside `readEntry`. When a component makes its definition during render, `readEntry` renews the subscription
  // already, so the parser costs no extra renewal.
  const parseEntry = createEntryParser()

  // Per definition, so its identity stays fixed and the subscription that receives it is not renewed.
  const readEntry = (): string | undefined => {
    const items = storage.get(entryKey)

    // An asynchronous storage reached a synchronous definition (#1002), in one of three ways.
    // The named factory got one from JavaScript, and it does not detect.
    // An adapter answered `get('')` synchronously, and `get(key)` returns a promise.
    // An adapter's `get` threw on `''`, so detection took it for synchronous.
    // Every write reads first, so this stops each of them.
    if (isPromise(items)) throwAsynchronousStorage('get', items)

    return items[entryKey]
  }

  const removeEntry = (): void => {
    const removal: unknown = storage.remove(entryKey)

    if (isPromise(removal)) throwAsynchronousStorage('remove', removal)
  }

  const clear = (): void => {
    // A backend that reports its own writes reports no removal of an absent entry, so the feed delivers none either.
    // The removal is still issued, as the caller asked.
    if (readEntry() === undefined) removeEntry()
    else feed.writeSync(undefined, removeEntry)
  }

  // `initialValue` is kept as given, so a write for an uncommitted key resolves it afresh.
  const createKeyRecord = <T>(key: string, initialValue: T | (() => T)): UnscopedKeyRecord<KeyRecord<T>> => {
    const persisted = readPersistedValue<T>(key, initialValue, readEntry(), parseEntry)

    return {
      initialValue,
      latestValue: persisted.value,
      valueSource: { current: persisted.source },
      takenCount: 0,
      valueTakenAt: 0,
    }
  }

  // Read after any updater ran, so a write the updater made to another key survives.
  const persist = <T>(target: KeyRecord<T>, value: T): void => {
    const item = getNewItem<T>(target.key, readEntry(), value)

    feed.writeSync(item, () => storage.set({ [entryKey]: item }))
  }

  // Only an updater needs what storage holds.
  const resolveFromStorage = <T>(target: KeyRecord<T>, newState: React.SetStateAction<T>): T =>
    isFunction(newState) ? resolveStoredUpdate<T>(target.key, target.initialValue, newState, readEntry()) : newState

  const persistUncommitted = <T>(record: KeyRecord<T>, newState: React.SetStateAction<T>): void => {
    persist(record, resolveFromStorage(record, newState))
  }

  // No read: the record holds what storage held at the hook's last read or storage report.
  const afterFailedWrite = <T>(_target: KeyRecord<T>, writeError: unknown, rollback: Rollback<T>): never => {
    rollback.undo()

    throw writeError
  }

  return {
    kind: 'sync',
    entryKey,
    storage,
    visitScope,
    readEntry,
    parseEntry,
    changes: feed.changes,
    createKeyRecord,
    persistence: { persist, persistUncommitted, resolveFromStorage, afterFailedWrite },
    clear,
  }
}
