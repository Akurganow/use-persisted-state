import type React from 'react'
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'

import type { AsyncPersistedStateDefinition, UseAsyncPersistedState } from './@types/hook'

import { requireAsyncDefinition } from './utils/definition'
import type { VisitRun } from './utils/async-definition'
import useStorageHandler from './utils/use-storage-handler'
import useKeyRecordState from './utils/use-key-record-state'
import parsePersistedEntry, { hasOwnPersistedKey } from './utils/parse-persisted-entry'
import { isSameStoredSource, readPersistedValue, storedSource, type ValueSource } from './utils/get-persisted-value'

/** Whether `entry` still holds what a storage report described for `key`. */
function holdsReportedState(key: string, entry: string | undefined, reported: ValueSource): boolean {
  let parsed: ReturnType<typeof parsePersistedEntry>

  try {
    parsed = parsePersistedEntry(entry)
  } catch {
    // The write that left this entry has a report of its own, which logs it.
    return false
  }

  // A removal is reported with the initial source.
  if (!hasOwnPersistedKey(parsed, key)) return reported.from === 'initial'

  return isSameStoredSource(storedSource(parsed[key]), reported)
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
  const { safeStorageKey, storage, readEntry, createKeyRecord, persistence } = requireAsyncDefinition(definition)

  // A definition made during render has a new `readEntry` each render; in the deps it would rerun the load forever.
  const latestReadEntry = useRef(readEntry)

  // An abandoned render must not change the read used by the active load.
  useLayoutEffect(() => {
    latestReadEntry.current = readEntry
  }, [readEntry])

  const { visitRecord, value, applyVisitValue, setValue } = useKeyRecordState(
    key,
    () => createKeyRecord<T>(key, initialValue),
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
  // shortcut: a set with a value drops a report under check, even if its write fails; the next change or load corrects it.
  const applyReportedValue = useCallback(
    (reportedValue: T, source: ValueSource): void => {
      const { run, writeCount } = visitRecord

      latestReadEntry.current().then(
        entry => {
          if (!run?.isActive || visitRecord.writeCount !== writeCount) return
          // Storage has moved on, and the change that moved it brings its own report.
          if (!holdsReportedState(visitRecord.key, entry, source)) return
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
    safeStorageKey,
    applyReportedValue,
    storage,
    initialValue,
    visitRecord.valueSource,
  )

  useEffect(() => {
    const run: VisitRun = { isActive: true }
    const { takenCount } = visitRecord

    visitRecord.run = run

    const loadPersistedValue = async (): Promise<void> => {
      try {
        const entry = await latestReadEntry.current()

        // A value taken after the load began is newer than what it read.
        // shortcut: that value wins even if its write fails; the next change or load corrects it.
        if (!run.isActive || visitRecord.takenCount !== takenCount) return

        const persisted = readPersistedValue<T>(visitRecord.key, () => visitRecord.initialValue, entry)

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
