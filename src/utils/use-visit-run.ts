import { useEffect } from 'react'

import type { KeyRecord, VisitRun } from './use-key-record-state'

/**
 * Opens a run of the visit's effects on the record, and ends the run when the effects clean up: when `<Activity>`
 * hides the hook, when the hook unmounts and when the hook starts another visit. The subscription in
 * `useStorageHandler` begins and ends in the same commits, so the record's run is active while the hook listens to its
 * entry. One gap remains. For a definition made during render, the synchronous hook renews its subscription within a
 * commit while the run stays open. An effect of another component can run between the old listener and the new one.
 * The hook reads the entry again as it subscribes, but an updater given in that gap starts from the record's value.
 * `KeyRecord.run` names the code that reads the run.
 *
 * @param onOpen Gets each run as it opens. It must keep its identity during a visit, because a new function opens a
 * new run.
 */
export default function useVisitRun(visitRecord: KeyRecord<unknown>, onOpen?: (run: VisitRun) => void): void {
  useEffect(() => {
    const run: VisitRun = { isActive: true }
    // The record's readers see `run` as read-only.
    const opened: { run: VisitRun | undefined } = visitRecord

    opened.run = run
    onOpen?.(run)

    return () => {
      run.isActive = false
    }
  }, [visitRecord, onOpen])
}
