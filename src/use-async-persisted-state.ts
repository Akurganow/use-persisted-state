import type React from 'react'
import { useCallback } from 'react'

import type { AsyncPersistedStateDefinition, UseAsyncPersistedState } from './@types/hook'

import {
  type AsyncKeyRecord,
  confirmValue,
  holdsSource,
  requireAsyncDefinition,
  type SkipCounts,
  trustedConfirmed,
  type WaitingReport,
} from './utils/async-definition'
import useStorageHandler, { type SkipReason } from './utils/use-storage-handler'
import useKeyRecordState, { type VisitRun } from './utils/use-key-record-state'
import useVisitRun from './utils/use-visit-run'
import { createEntryParser } from './utils/parse-persisted-entry'
import {
  isSameStoredSource,
  type PersistedValue,
  readPersistedValue,
  type ValueSource,
} from './utils/get-persisted-value'

/**
 * Whether a report the subscription skipped shows that storage moved past `source`, what a report check reported or
 * a load read. `before` holds the counts taken when that check or read started. The read may predate the skipped
 * report. A skipped report starts no check of its own, except the one `handleSkippedReport` starts while
 * `isHeldItemChanging` holds. That report is still counted here.
 */
function isOvertakenBySkip(before: SkipCounts, now: SkipCounts, source: ValueSource): boolean {
  // An 'unchanged' skip found the item the hook holds. A pending check reported another item, and a load may have read
  // an item that has since been replaced. An 'unparseable' skip overtakes both, as `holdsSource` treats such an
  // entry.
  if (now.unchanged !== before.unchanged || now.unparseable !== before.unparseable) return true

  // An entry without the item is what a removal leaves, so that skip overtakes only a stored item.
  return source.from !== 'initial' && now.absent !== before.absent
}

/**
 * Whether a report check may apply what a report described as `source`, given the `entry` its read found.
 * `skipsBefore` holds the skip counts taken when that read started.
 */
function passesCheck<T>(
  record: AsyncKeyRecord<T>,
  skipsBefore: SkipCounts,
  entry: string | undefined,
  source: ValueSource,
): boolean {
  if (isOvertakenBySkip(skipsBefore, record.skippedReportCounts, source)) return false
  // Storage has moved on, and the change that moved it brings its own report.
  if (!holdsSource(record.key, entry, source, record.parseEntry)) return false

  // The handler's skip saw the source at arrival; another check may have applied the item since.
  return !isSameStoredSource(record.valueSource.current, source)
}

// Parses the entries that writes under way leave. Apart from each definition's parser, so the hooks keep their cached
// entry, and the hooks that test one write parse its entry once. It holds the last such entry alive.
const parseWrittenEntry = createEntryParser()

/**
 * Whether a write or removal of the definition under way changes the item the record holds. The landing of that write
 * reaches the hook without a check. So a report of the held item that arrives meanwhile may be another writer that
 * stored the item again after the write, and the hook checks it. An entry a write leaves always parses.
 */
function isHeldItemChanging<T>(record: AsyncKeyRecord<T>): boolean {
  const held = record.valueSource.current

  return record.feed.writesUnderWay().some(written => !holdsSource(record.key, written, held, parseWrittenEntry))
}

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

  // A report can arrive after newer writes have landed, so it applies only while storage still holds it.
  // shortcut: report checks assume the backend answers reads in call order; number the checks if one does not.
  // A report that passes becomes the confirmed value, and the sets still pending replay on it. A write of the
  // definition needs no check: the feed delivers it in the write's queue turn, before any newer write can land.
  const applyReportedValue = useCallback(
    (reportedValue: T, source: ValueSource, isOwnWrite?: boolean): void => {
      if (isOwnWrite) {
        applyVisitValue(confirmValue(visitRecord, reportedValue), source)

        return
      }

      const { run, waitingReports } = visitRecord
      const confirmIfPasses = (entry: string | undefined, skipsBefore: SkipCounts): boolean => {
        if (!run?.isActive || !passesCheck(visitRecord, skipsBefore, entry, source)) return false

        applyVisitValue(confirmValue(visitRecord, reportedValue), source)

        return true
      }
      // A write's read at its turn may serve as this check. Only a skip after both the report's arrival and the start
      // of that read is evidence against the report. A skip of an own write that landed between them is not. The counts
      // only grow, so the later of the two decides. Which one is later depends on whether the report arrived before
      // that read, so both are tried.
      const skipsAtReport = { ...visitRecord.skippedReportCounts }
      const waiting: WaitingReport = (stored, skipsAtRead) =>
        confirmIfPasses(stored, skipsAtReport) || confirmIfPasses(stored, skipsAtRead)
      // Says whether the report was still waiting. A write's read that confirmed it has removed it already.
      const stopWaiting = (): boolean => {
        const index = waitingReports.indexOf(waiting)

        if (index === -1) return false

        waitingReports.splice(index, 1)

        return true
      }

      waitingReports.push(waiting)
      visitRecord
        .readEntryInTurn(
          // Counted when the read starts. A report skipped earlier is no evidence against this one, because the read
          // finds the change that report was about, such as an own write that landed while the check waited.
          () => ({ ...visitRecord.skippedReportCounts }),
          (entry, skipsBefore) => {
            // Applied once: a removal's initial source never matches what the hook holds, so applying it again could
            // replace what the write stored.
            if (stopWaiting()) confirmIfPasses(entry, skipsBefore)
          },
        )
        .catch((err: unknown) => {
          stopWaiting()
          // Nothing awaits a report, so an unclaimed rejection would surface as an uncaught error.
          console.error("use-persisted-state: Can't read value from storage", err)
        })
    },
    [visitRecord, applyVisitValue],
  )

  const handleSkippedReport = useCallback(
    (reason: SkipReason): void => {
      visitRecord.skippedReportCounts[reason] += 1

      const { confirmed } = visitRecord

      // An unchanged report carries the item of the confirmed value. So the hook checks it as a report of the confirmed
      // value, with that item's source. The check reads once the write under way has landed, and by then the hook shows
      // what that write left. If storage still holds the reported item, the check applies it.
      if (reason === 'unchanged' && confirmed && isHeldItemChanging(visitRecord)) {
        applyReportedValue(confirmed.value, visitRecord.valueSource.current)
      }
    },
    [visitRecord, applyReportedValue],
  )

  // Subscribed before the load, or a write between the read and the subscription would be lost.
  // A removal resets to the `initialValue` passed now, not the record's.
  // No `readEntry`: the load below reads the entry, and the render reads nothing.
  // The record's feed is the feed of the hook's entry, because a hook whose entry changes starts a new visit.
  useStorageHandler<T>(visitRecord.key, applyReportedValue, initialValue, visitRecord.valueSource, {
    parseEntry: visitRecord.parseEntry,
    onSkippedReport: handleSkippedReport,
    changes: visitRecord.feed.changes,
    isOwnWrite: visitRecord.feed.isOwnWrite,
  })

  const loadPersistedValue = useCallback(
    async (run: VisitRun): Promise<void> => {
      try {
        let persisted: PersistedValue<T>
        let skipsBefore: SkipCounts

        // A report skipped during a read may mean storage changed after the read began, and the skip applied nothing.
        // The load reads again while `isOvertakenBySkip` finds such a skip. Each extra read needs another change to the
        // entry, and an inactive run ends the loop, so it needs no retry cap. Any 'unchanged' skip sends the load back.
        // So each write to another key costs one more read, even when the load already read the item the hook shows.
        // This relies on the backend reporting a change before a read that began earlier resolves, as report checks do.
        do {
          const { entry, started } = await visitRecord.readEntry(() => {
            visitRecord.lastRunToRead = run

            return { ...visitRecord.skippedReportCounts }
          })

          skipsBefore = started

          if (!run.isActive) return

          // A value confirmed since the load began to read, by a landed write or a checked report, is newer than what
          // the load read. One confirmed before that stays when the entry still holds it. Applied again, it could get a
          // new identity, and a value that JSON omits, such as `undefined`, would become the initial value.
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
        } while (isOvertakenBySkip(skipsBefore, visitRecord.skippedReportCounts, persisted.source))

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
