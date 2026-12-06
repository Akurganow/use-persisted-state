import type React from 'react'
import { isFunction } from '@plq/is'

import type { AsyncStorage } from '../@types/storage'

import type { KeyRecord } from './use-key-record-state'
import getNewItem from './get-new-item'
import { INITIAL_SOURCE, resolveStoredUpdate } from './get-persisted-value'

export type VisitRun = { isActive: boolean }

export interface AsyncKeyRecord<T> extends KeyRecord<T> {
  // Resolved at creation, because it is shown until the load lands; pass it wrapped, since it may be a function.
  readonly initialValue: T
  // Bumped by each set that takes a value; a report check compares it to drop a report a set overtook.
  writeCount: number
  // Counts sets queued on the waiting route; `shouldWait` reads it so later sets queue behind them.
  waitingCount: number
  // Opened by the load effect; work a run began applies nothing once it has ended (hidden or unmounted).
  run: VisitRun | undefined
}

function hasTakenValue(record: AsyncKeyRecord<unknown>): boolean {
  return record.takenCount > 0
}

interface AsyncPersistence {
  persist: <T>(target: AsyncKeyRecord<T>, value: T) => Promise<void>
  persistUncommitted: <T>(record: AsyncKeyRecord<T>, newState: React.SetStateAction<T>) => Promise<void>
  waitingUpdates: {
    shouldWait: <T>(record: AsyncKeyRecord<T>, newState: React.SetStateAction<T>) => boolean
    persistWaiting: <T>(
      target: AsyncKeyRecord<T>,
      newState: React.SetStateAction<T>,
      onResolved: (value: T, shouldShow: boolean) => void,
    ) => Promise<void>
  }
}

/** What the hooks and `clear` need of an asynchronous storage; built once, so its identity and write chain stay fixed. */
export interface AsyncDefinition {
  readonly kind: 'async'
  readonly safeStorageKey: string
  readonly storage: AsyncStorage
  readonly readEntry: () => Promise<string | undefined>
  readonly createKeyRecord: <T>(key: string, initialValue: T | (() => T)) => AsyncKeyRecord<T>
  readonly persistence: AsyncPersistence
  readonly clear: () => Promise<void>
}

export function createAsyncDefinition(storageKey: string, storage: AsyncStorage): AsyncDefinition {
  const safeStorageKey = `persisted_state_hook:${storageKey}`

  // Storing is read-merge-write on one shared entry, so overlapping writers would drop each other's keys.
  let entryWrites: Promise<unknown> = Promise.resolve()

  const clear = (): Promise<void> => {
    // In the same chain as writes, or a queued write lands after the removal and restores what was cleared.
    const removal = entryWrites.then(() => storage.remove(safeStorageKey))

    entryWrites = removal.catch(() => undefined)

    return removal
  }

  const queueEntryWrite = (toNewItem: (entry: string | undefined) => string): Promise<void> => {
    const write = entryWrites.then(async () => {
      const persistedItem = await storage.get(safeStorageKey)

      await storage.set({ [safeStorageKey]: toNewItem(persistedItem[safeStorageKey]) })
    })

    // The chain must outlive a failed write; the rejection still reaches the caller through `write`.
    entryWrites = write.catch(() => undefined)

    return write
  }

  // Behind every queued write, so the entry it returns is no older than any of them.
  const readEntry = async (): Promise<string | undefined> => {
    await entryWrites

    const items = await storage.get(safeStorageKey)

    return items[safeStorageKey]
  }

  const createKeyRecord = <T>(key: string, initialValue: T | (() => T)): AsyncKeyRecord<T> => {
    const resolvedInitialValue = isFunction(initialValue) ? initialValue() : initialValue

    return {
      key,
      initialValue: resolvedInitialValue,
      latestValue: resolvedInitialValue,
      valueSource: { current: INITIAL_SOURCE },
      takenCount: 0,
      writeCount: 0,
      waitingCount: 0,
      run: undefined,
    }
  }

  const persist = <T>(target: AsyncKeyRecord<T>, value: T): Promise<void> => {
    target.writeCount += 1

    return queueEntryWrite(entry => getNewItem<T>(target.key, entry, value))
  }

  // Queued behind earlier writes; no writeCount: the hook has committed another key, so the reducer drops this record's reports.
  const persistUncommitted = <T>(record: AsyncKeyRecord<T>, newState: React.SetStateAction<T>): Promise<void> =>
    queueEntryWrite(entry =>
      getNewItem<T>(
        record.key,
        entry,
        resolveStoredUpdate<T>(record.key, () => record.initialValue, newState, entry),
      ),
    )

  // So an early updater cannot overwrite what storage holds, and sets stay in call order.
  // shortcut: a set queued behind a failed read is not shown, even one that needs no stored value; show it if asked.
  const persistWaiting = <T>(
    target: AsyncKeyRecord<T>,
    newState: React.SetStateAction<T>,
    onResolved: (value: T, shouldShow: boolean) => void,
  ): Promise<void> => {
    target.waitingCount += 1

    return queueEntryWrite(entry => {
      const newValue = resolveStoredUpdate<T>(target.key, () => target.initialValue, newState, entry)

      // Counted once it has a value, so a report checked meanwhile still applies if the updater throws.
      target.writeCount += 1
      // A record that has not run may be from a discarded render; taking nothing keeps its later updaters waiting.
      if (target.run) onResolved(newValue, target.run.isActive)

      return getNewItem<T>(target.key, entry, newValue)
    }).finally(() => {
      target.waitingCount -= 1
    })
  }

  return {
    kind: 'async',
    safeStorageKey,
    storage,
    readEntry,
    createKeyRecord,
    persistence: {
      persist,
      persistUncommitted,
      waitingUpdates: {
        shouldWait: <T>(record: AsyncKeyRecord<T>, newState: React.SetStateAction<T>): boolean =>
          record.waitingCount > 0 || (!hasTakenValue(record) && isFunction(newState)),
        persistWaiting,
      },
    },
    clear,
  }
}
