import type React from 'react'
import { useCallback } from 'react'

import type { AsyncPersistedStateDefinition, UseAsyncPersistedState } from './@types/hook'

import { type AsyncKeyRecord, confirmValue, requireAsyncDefinition, trustedConfirmed } from './utils/async-definition'
import useStorageHandler from './utils/use-storage-handler'
import useKeyRecordState, { type VisitRun } from './utils/use-key-record-state'
import useVisitRun from './utils/use-visit-run'
import { type PersistedValue, readPersistedValue, type ValueSource } from './utils/get-persisted-value'

/**
 * Keeps one key of an asynchronous storage in React state. The setter resolves once the write has landed, and rejects
 * with the write error when the write fails. An updater can run more than once per set, so it must be pure.
 *
 * @param definition What `definePersistedState` returned for an asynchronous storage.
 * @throws {TypeError} When `definition` is not from `definePersistedState`, or is one of a synchronous
 * storage; use `usePersistedState` for that.
 */
export default function useAsyncPersistedState<T>(
  definition: AsyncPersistedStateDefinition,
  key: string,
  initialValue: T | (() => T),
): UseAsyncPersistedState<T> {
  const { visitScope, createKeyRecord, persistence } = requireAsyncDefinition(definition)

  const { visitRecord, value, applyVisitValue, setValue } = useKeyRecordState<AsyncKeyRecord<T>>(
    key,
    visitScope,
    () => createKeyRecord<T>(initialValue),
    persistence,
  )

  // An updater that throws at its write's turn rejects, as a failed write does.
  const setPersistedState = useCallback(
    async (newState: React.SetStateAction<T>): Promise<void> => {
      await setValue(newState)
    },
    [setValue],
  )

  // The feed hands on the definition's own landed writes, and what a read finds when another writer's change is
  // reported. Each becomes the confirmed value, and the sets still pending replay on it.
  const applyStoredValue = useCallback(
    (stored: T, source: ValueSource): void => {
      applyVisitValue(confirmValue(visitRecord, stored), source)
    },
    [visitRecord, applyVisitValue],
  )

  // Subscribed before the load, or a write between the read and the subscription would be lost.
  // A removal resets to the `initialValue` passed now, not the record's.
  // No `readEntry`: the load below reads the entry, and the render reads nothing.
  // The record's feed is the feed of the hook's entry, because a hook whose entry changes starts a new visit.
  useStorageHandler<T>(visitRecord.key, applyStoredValue, initialValue, visitRecord.valueSource, {
    parseEntry: visitRecord.parseEntry,
    changes: visitRecord.feed.changes,
  })

  const loadPersistedValue = useCallback(
    async (run: VisitRun): Promise<void> => {
      try {
        let persisted: PersistedValue<T>
        let changesBefore = 0
        let confirmedBefore: AsyncKeyRecord<T>['confirmed']

        // A change the feed learned of during a read may be newer than what the read finds, and it can reach the hook
        // with nothing to apply, such as an entry without the hook's key. So the load reads again. Each extra read
        // needs another change to the entry, and an inactive run ends the loop, so it needs no retry cap. This relies
        // on the backend reporting a change before a read that began earlier resolves.
        do {
          const entry = await visitRecord.readEntry(() => {
            visitRecord.lastRunToRead = run
            changesBefore = visitRecord.feed.changeCount()
            confirmedBefore = visitRecord.confirmed
          })

          if (!run.isActive) return

          const { confirmed } = visitRecord

          // A value confirmed during the read is newer than what the load read when a landed write brought it. It can
          // be older when a check that began to read before the load brought it. So it stays only when the entry holds
          // it, and otherwise the load reads again. One confirmed earlier stays on the same condition. Applied again,
          // it could get a new identity, and a value that JSON omits, such as `undefined`, would become the initial
          // value.
          if (confirmed && confirmed !== confirmedBefore) confirmed.shouldMatchEntry = true

          const trusted = trustedConfirmed(visitRecord, entry)

          if (trusted) {
            // Later writes in this run start from the value without comparing it with storage again.
            trusted.shouldMatchEntry = false

            return
          }

          persisted = readPersistedValue<T>(
            visitRecord.key,
            () => visitRecord.initialValue,
            entry,
            visitRecord.parseEntry,
          )
        } while (visitRecord.feed.changeCount() !== changesBefore || visitRecord.confirmed !== confirmedBefore)

        // A set still pending replays on what the load read.
        applyVisitValue(confirmValue(visitRecord, persisted.value), persisted.source)
      } catch (err) {
        // Nothing awaits this load, so an unclaimed rejection would surface as an uncaught error.
        console.error("use-persisted-state: Can't read value from storage", err)
      }
    },
    [visitRecord, applyVisitValue],
  )

  // `loadPersistedValue` keeps its identity during a visit, so each run of the visit's effects loads once.
  useVisitRun(visitRecord, visitRecord.feed.changes, loadPersistedValue)

  return [value, setPersistedState]
}
