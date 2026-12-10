import type React from 'react'
import { useCallback, useEffect } from 'react'

import type { AsyncPersistedStateDefinition, UseAsyncPersistedState } from './@types/hook'

import { requireAsyncDefinition } from './utils/definition'
import type { VisitRun } from './utils/async-definition'
import useStorageHandler from './utils/use-storage-handler'
import useKeyRecordState, { holdsValueTakenSince, markOf } from './utils/use-key-record-state'
import type { ParseEntry } from './utils/parse-persisted-entry'
import { isSameStoredSource, readPersistedValue, readStoredItem, type ValueSource } from './utils/get-persisted-value'

/** Whether `entry` still holds what a storage report described for `key`. */
function holdsReportedState(
  key: string,
  entry: string | undefined,
  reported: ValueSource,
  parseEntry: ParseEntry,
): boolean {
  let parsed: ReturnType<ParseEntry>

  try {
    parsed = parseEntry(entry)
  } catch {
    // The write that left this entry has a report of its own, which logs it.
    return false
  }

  const stored = readStoredItem(parsed, key)

  // A removal is reported with the initial source.
  if (stored === undefined) return reported.from === 'initial'

  return isSameStoredSource(stored.source, reported)
}

/**
 * Keeps one key of an asynchronous storage in React state. The setter resolves once the write has landed.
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
  const { entryKey, storage, visitScope, createKeyRecord, persistence } = requireAsyncDefinition(definition)

  const { visitRecord, value, applyVisitValue, setValue } = useKeyRecordState(
    key,
    visitScope,
    () => createKeyRecord<T>(initialValue),
    persistence,
  )

  // An updater that throws rejects, as a failed write does.
  const setPersistedState = useCallback(
    async (newState: React.SetStateAction<T>): Promise<void> => {
      await setValue(newState)
    },
    [setValue],
  )

  // A report can arrive after newer writes have landed, so it applies only while storage still holds it.
  // shortcut: report checks assume the backend answers reads in call order; number the checks if one does not.
  // A set with a value drops a report under check. If its write fails, the rollback read shows what storage holds.
  // If that read fails too, the hook shows the value it held before the set.
  const applyReportedValue = useCallback(
    (reportedValue: T, source: ValueSource): void => {
      const { run, writeCount } = visitRecord

      visitRecord.readEntry().then(
        entry => {
          if (!run?.isActive || visitRecord.writeCount !== writeCount) return
          // Storage has moved on, and the change that moved it brings its own report.
          if (!holdsReportedState(visitRecord.key, entry, source, visitRecord.parseEntry)) return
          // The handler's skip saw the source at arrival; another check may have applied the item since.
          if (isSameStoredSource(visitRecord.valueSource.current, source)) return

          applyVisitValue(reportedValue, source)
        },
        (err: unknown) => {
          // Nothing awaits a report, so an unclaimed rejection would surface as an uncaught error.
          console.error("use-persisted-state: Can't read value from storage", err)
        },
      )
    },
    [visitRecord, applyVisitValue],
  )

  // Subscribed before the load, or a write between the read and the subscription would be lost.
  // A removal resets to the `initialValue` passed now, not the record's.
  // shortcut: a skipped report takes no value, so an older load still applies; make it drop the load if asked.
  useStorageHandler<T>(
    visitRecord.key,
    entryKey,
    applyReportedValue,
    storage,
    initialValue,
    visitRecord.valueSource,
    undefined,
    visitRecord.parseEntry,
  )

  useEffect(() => {
    const run: VisitRun = { isActive: true }
    const mark = markOf(visitRecord)

    visitRecord.run = run

    const loadPersistedValue = async (): Promise<void> => {
      try {
        const entry = await visitRecord.readEntry()

        // A value taken after the load began is newer than what it read. One whose write failed and was undone
        // is not: it left no value, so the load still applies.
        if (!run.isActive || holdsValueTakenSince(visitRecord, mark)) return

        const persisted = readPersistedValue<T>(
          visitRecord.key,
          () => visitRecord.initialValue,
          entry,
          visitRecord.parseEntry,
        )

        applyVisitValue(persisted.value, persisted.source)
      } catch (err) {
        // Nothing awaits this load, so an unclaimed rejection would surface as an uncaught error.
        console.error("use-persisted-state: Can't read value from storage", err)
      }
    }

    loadPersistedValue()

    return () => {
      run.isActive = false
    }
  }, [visitRecord, applyVisitValue])

  return [value, setPersistedState]
}
