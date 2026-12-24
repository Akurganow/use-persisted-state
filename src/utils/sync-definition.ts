import type React from 'react'
import isFunction from '@plq/is/is-function'
import isPromise from '@plq/is/is-promise'

import type { PersistedStateDefinition } from '../@types/hook'
import type { Storage, StorageChangeEvent } from '../@types/storage'

import { readKind, type SyncDeclaration, toEntryKey, type VisitScope } from './definition'
import type { KeyRecord, UnscopedKeyRecord } from './use-key-record-state'
import getNewItem from './get-new-item'
import { readPersistedValue, readUpdaterStart } from './get-persisted-value'
import { createEntryParser, type ParseEntry } from './parse-persisted-entry'
import { createEntryFeed } from './entry-feed'

interface SyncKeyRecord<T> extends KeyRecord<T> {
  /**
   * The sequence number of the definition's last change of the key, taken just before the record read storage, or of
   * the record's own last write that landed. A change that reaches the hook while it listens does not update it.
   */
  knownChange: number
}

interface SyncPersistence {
  persist: <T>(target: SyncKeyRecord<T>, value: T, onReported?: () => void) => void
  hasMissedChange: (target: SyncKeyRecord<unknown>) => boolean
  persistUncommitted: <T>(record: SyncKeyRecord<T>, newState: React.SetStateAction<T>) => void
  resolveFromStorage: <T>(target: KeyRecord<T>, newState: React.SetStateAction<T>) => T
}

/**
 * The internal definition: what the hooks and `clear` need of a synchronous storage. Its identity stays fixed.
 * Several public definitions can share one, as `useSyncDefinition` explains. Here, "the definition" means this object.
 */
export interface SyncDefinition {
  readonly visitScope: VisitScope
  readonly readEntry: () => string | undefined
  readonly parseEntry: ParseEntry
  /** The definition's own writes and removals, and the backend's reports of its entry, for its hooks. */
  readonly changes: StorageChangeEvent
  readonly createKeyRecord: <T>(key: string, initialValue: T | (() => T)) => UnscopedKeyRecord<SyncKeyRecord<T>>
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

// `useSyncDefinition` reuses the result for any declaration of the same name and storage, so it must depend on
// nothing else.
function createSyncDefinition(name: string, storage: Storage): SyncDefinition {
  const entryKey = toEntryKey(name)
  const visitScope: VisitScope = { visitStorage: storage, visitEntry: entryKey }
  const feed = createEntryFeed(storage, entryKey)

  // One parser per definition, so the hooks that share the entry parse it once.
  const parseEntry = createEntryParser()

  // Per definition, so its identity stays fixed and the subscription that receives it is not renewed.
  const readEntry = (): string | undefined => {
    const items = storage.get(entryKey)

    // An asynchronous storage reached a synchronous definition (#1002), in one of three ways.
    // The named factory got one from JavaScript, and it does not detect.
    // An adapter answered `get('')` synchronously, and `get(key)` returns a promise.
    // An adapter's `get` threw on `''`, so detection took it for synchronous.
    // Every write reads first, so this stops each of them. A clear reads first while the feed has passed its hooks
    // nothing. A hook of such a storage throws at its first read, before it subscribes.
    if (isPromise(items)) throwAsynchronousStorage('get', items)

    return items[entryKey]
  }

  // This definition numbers its writes and clears in one sequence, for the records whose hook does not listen yet. It
  // keeps the number of the last write per key, so a write of another key does not send an updater to storage. A value
  // there has lost what JSON cannot store. A clear changes every key, so its number replaces those of earlier writes.
  const lastWrites = new Map<string, number>()
  let lastClear = 0
  let lastChange = 0
  const lastChangeOf = (key: string): number => lastWrites.get(key) ?? lastClear

  const removeEntry = (): void => {
    lastChange += 1
    lastClear = lastChange
    lastWrites.clear()

    const removal: unknown = storage.remove(entryKey)

    if (isPromise(removal)) throwAsynchronousStorage('remove', removal)
  }

  const clear = (): void => {
    feed.clearSync(readEntry, removeEntry)
  }

  // `initialValue` is kept as given, so a write for an uncommitted key resolves it afresh.
  const createKeyRecord = <T>(key: string, initialValue: T | (() => T)): UnscopedKeyRecord<SyncKeyRecord<T>> => {
    // Taken before the read, so a write that an `initialValue` function makes counts as newer.
    const knownChange = lastChangeOf(key)
    const persisted = readPersistedValue<T>(key, initialValue, readEntry(), parseEntry)

    return {
      initialValue,
      latestValue: persisted.value,
      valueSource: persisted.source,
      takenCount: 0,
      knownChange,
    }
  }

  // Read after any updater ran, so a write the updater made to another key survives.
  const persist = <T>(target: SyncKeyRecord<T>, value: T, onReported?: () => void): void => {
    const item = getNewItem<T>(target.key, readEntry(), value)

    // Numbered before the backend call, so a write that a storage listener makes during the call counts as newer.
    lastChange += 1
    lastWrites.set(target.key, lastChange)
    const ownChange = lastChange
    // Called when the write returns, and when the backend reported it before it threw. After an unreported throw the
    // hook puts back its old value, which may have missed an earlier change.
    const noteLanding = (): void => {
      target.knownChange = ownChange
    }

    feed.writeSync(
      item,
      () => storage.set({ [entryKey]: item }),
      () => {
        noteLanding()
        onReported?.()
      },
    )
    noteLanding()
  }

  // Only an updater needs what storage holds.
  const resolveFromStorage = <T>(target: KeyRecord<T>, newState: React.SetStateAction<T>): T =>
    isFunction(newState) ? newState(readUpdaterStart<T>(target.key, target.initialValue, readEntry())) : newState

  const hasMissedChange = (target: SyncKeyRecord<unknown>): boolean => target.knownChange !== lastChangeOf(target.key)

  const persistUncommitted = <T>(record: SyncKeyRecord<T>, newState: React.SetStateAction<T>): void => {
    persist(record, resolveFromStorage(record, newState))
  }

  return {
    visitScope,
    readEntry,
    parseEntry,
    changes: feed.changes,
    createKeyRecord,
    persistence: { persist, hasMissedChange, persistUncommitted, resolveFromStorage },
    clear,
  }
}

/** The internal definition of `declaration`: the one it already holds, or a new one kept on it for every later use. */
export function buildSyncDefinitionOnce(declaration: SyncDeclaration): SyncDefinition {
  // Every call after the first costs two field reads and one comparison, and allocates nothing.
  declaration.built ??= createSyncDefinition(declaration.name, declaration.storage)

  return declaration.built
}

/** For a hook of a synchronous storage. */
export function requireSyncDeclaration(definition: PersistedStateDefinition): SyncDeclaration {
  const kind = readKind(definition)

  if (kind !== 'sync') {
    throw new TypeError(
      kind === 'async'
        ? 'use-persisted-state: usePersistedState got a definition of an asynchronous storage. Use useAsyncPersistedState with it.'
        : 'use-persisted-state: usePersistedState got a value that is not a definition. Pass the result of definePersistedState(name, storage).',
    )
  }

  return definition as unknown as SyncDeclaration
}
