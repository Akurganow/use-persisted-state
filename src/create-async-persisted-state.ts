import type React from 'react'
import { useCallback, useEffect, useState } from 'react'
import { isFunction } from '@plq/is'

import useStorageHandler from './utils/use-storage-handler'
import getNewValue from './utils/get-new-value'
import getNewItem from './utils/get-new-item'
import parsePersistedEntry, { hasOwnPersistedKey } from './utils/parse-persisted-entry'
import { CALLER_SOURCE, INITIAL_SOURCE, readPersistedValue, type ValueSource } from './utils/get-persisted-value'

import type { AsyncStorage } from './@types/storage'
import type { PersistedState, UsePersistedState } from './@types/hook'

/**
 * What a hook knows about one key. A key change replaces the record instead of resetting it, so a load,
 * a storage report or a setter still at work for the previous key updates a record nothing reads any
 * more. It is held in state, like the instance React's `useSyncExternalStore` shim keeps, and its fields
 * change only outside render.
 */
interface KeyRecord<T> {
  key: string
  initialValue: T
  // Updater functions must resolve against the last applied value, not the render closure's.
  latestValue: T
  valueSource: { current: ValueSource }
  // Counters rather than flags: work in flight compares them with what it saw when it started, so
  // starting new work never has to clear a mark that something earlier in the same commit raised.
  appliedCount: number
  writeCount: number
}

interface ShownValue<T> {
  record: KeyRecord<T>
  value: T
}

function createKeyRecord<T>(key: string, initialValue: T | (() => T)): KeyRecord<T> {
  const resolvedInitialValue = isFunction(initialValue) ? initialValue() : initialValue

  return {
    key,
    initialValue: resolvedInitialValue,
    latestValue: resolvedInitialValue,
    valueSource: { current: INITIAL_SOURCE },
    appliedCount: 0,
    writeCount: 0,
  }
}

/** Whether `entry` still holds what a storage report described for `key`. */
function holdsReportedState(key: string, entry: string | undefined, reported: ValueSource): boolean {
  let parsed: ReturnType<typeof parsePersistedEntry>

  try {
    parsed = parsePersistedEntry(entry)
  } catch {
    // Deliberately not reported here: the write that left this entry has a report of its own, and the
    // listener logs the entry when that report arrives. It matches no state a report could describe.
    return false
  }

  if (!hasOwnPersistedKey(parsed, key)) return reported.from === 'initial'

  return reported.from === 'storage' && reported.serialized === JSON.stringify(parsed[key])
}

export default function createAsyncPersistedState<S extends AsyncStorage>(
  storageKey: string,
  storage: S,
): [PersistedState, () => Promise<void>] {
  const safeStorageKey = `persisted_state_hook:${storageKey}`

  // Storing is read-merge-write on one shared entry, so overlapping writers would drop each other's keys.
  let entryWrites: Promise<unknown> = Promise.resolve()

  const clear = (): Promise<void> => {
    // In the same chain as writes, or a queued write lands after the removal and restores what was cleared.
    const removal = entryWrites.then(() => storage.remove(safeStorageKey))

    entryWrites = removal.catch(() => undefined)

    return removal
  }

  const commitEntry = <T>(key: string, newValue: T): Promise<void> => {
    const write = entryWrites.then(async () => {
      const persistedItem = await storage.get(safeStorageKey)
      const newItem = getNewItem<T>(key, persistedItem[safeStorageKey], newValue)

      await storage.set({ [safeStorageKey]: newItem })
    })

    // The chain must outlive a failed write; the rejection still reaches the caller through `write`.
    entryWrites = write.catch(() => undefined)

    return write
  }

  // Behind every operation already queued, so the entry it returns is no older than any of them. It does
  // not join the chain: a write queued after it is newer than what it read, and readers check for that.
  const readEntry = async (): Promise<string | undefined> => {
    await entryWrites

    const persist = await storage.get(safeStorageKey)

    return persist[safeStorageKey]
  }

  const usePersistedState = <T>(key: string, initialValue: T | (() => T)): UsePersistedState<T> => {
    const [shown, setShown] = useState<ShownValue<T>>(() => {
      const record = createKeyRecord(key, initialValue)

      return { record, value: record.initialValue }
    })

    // Adjusted during render, as React recommends for state that follows a prop: an Effect would first
    // commit the previous key's value under the new key, and a setter called then would derive from it.
    // React renders again before committing this pass, and a discarded render, such as a suspended
    // transition, discards the update with it.
    if (shown.record.key !== key) {
      const record = createKeyRecord(key, initialValue)

      setShown({ record, value: record.initialValue })
    }

    const { record, value } = shown

    const applyValue = useCallback(
      (newValue: T, source: ValueSource): void => {
        record.latestValue = newValue
        record.valueSource.current = source
        record.appliedCount += 1

        setShown(current => {
          // Late work for a key this hook has moved away from must not reach what the new key shows.
          if (current.record !== record || Object.is(current.value, newValue)) return current

          return { record, value: newValue }
        })
      },
      [record],
    )

    const setPersistedState = useCallback(
      async (newState: React.SetStateAction<T>): Promise<void> => {
        const newValue = getNewValue<T>(newState, record.latestValue)

        record.writeCount += 1
        applyValue(newValue, CALLER_SOURCE)

        await commitEntry<T>(record.key, newValue)
      },
      [record, applyValue],
    )

    // A report can arrive after newer writes of this hook have settled, as extension storage delivers
    // them, and a backend that does not report its own writes makes a report of another writer's change
    // look the same. The entry read behind those writes tells which state is current, so a report is
    // applied only while storage still holds what it describes.
    const applyReportedValue = useCallback(
      (reportedValue: T, source: ValueSource): void => {
        const writesBeforeRead = record.writeCount

        readEntry().then(
          entry => {
            // A write issued after the read was queued is newer than anything the read could confirm.
            if (record.writeCount !== writesBeforeRead) return

            // Storage has moved past this report; the change that moved it is reported in turn.
            if (!holdsReportedState(record.key, entry, source)) return

            const current = record.valueSource.current

            // An earlier report may have applied this item already; decoding it again changes its identity.
            if (source.from === 'storage' && current.from === 'storage' && current.serialized === source.serialized) {
              return
            }

            applyValue(reportedValue, source)
          },
          (err: unknown) => {
            // Nothing awaits a report, so an unclaimed rejection would surface as an uncaught error.
            console.error("use-persisted-state: Can't read value from storage", err)
          },
        )
      },
      [record, applyValue],
    )

    // Subscribed before the load: effects run in declaration order, and reading first would lose writes in between.
    useStorageHandler<T>(record.key, safeStorageKey, applyReportedValue, storage, initialValue, record.valueSource)

    useEffect(() => {
      // Separate from `appliedCount`: a load from an earlier run of this effect, such as one started before
      // `<Activity>` hid the hook, can settle first with an older snapshot. Applying it would also make the
      // current load look superseded, and the older value would stay.
      let isCancelled = false
      const appliedBeforeLoad = record.appliedCount

      const loadPersistedValue = async (): Promise<void> => {
        try {
          const entry = await readEntry()

          // A value applied after the load began is newer than what it read; one applied before it, such
          // as a child's mount effect setting a value in the same commit, is already part of that read.
          if (isCancelled || record.appliedCount !== appliedBeforeLoad) return

          const persisted = readPersistedValue<T>(record.key, record.initialValue, entry)

          applyValue(persisted.value, persisted.source)
        } catch (err) {
          // Nothing awaits this load, so an unclaimed rejection would surface as an uncaught error.
          console.error("use-persisted-state: Can't read value from storage", err)
        }
      }

      loadPersistedValue()

      return () => {
        isCancelled = true
      }
    }, [record, applyValue])

    return [value, setPersistedState]
  }

  return [usePersistedState, clear]
}
