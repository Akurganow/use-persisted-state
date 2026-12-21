import { useEffect } from 'react'

import type { StorageChangeEvent } from '../@types/storage'
import type { KeyRecord, VisitRun } from './use-key-record-state'

/**
 * Opens a run of the visit's effects on the record, and ends the run when the effects clean up. That happens when
 * `<Activity>` hides the hook, when it unmounts, when it starts another visit and when its subscription moves. The
 * subscription in `useStorageHandler` begins and ends in the same commits, so the record's run is active while the hook
 * listens to its entry. `KeyRecord.run` names the code that reads the run.
 *
 * @param changes What the hook subscribes to. Only the synchronous hook can get another one during a visit, because the
 * record of the asynchronous hook holds its feed.
 * @param onOpen Gets each run as it opens. It must keep its identity during a visit, because a new function opens a
 * new run.
 */
export default function useVisitRun(
  visitRecord: KeyRecord<unknown>,
  changes: StorageChangeEvent,
  onOpen?: (run: VisitRun) => void,
): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: other `changes` renew the subscription, and an effect of another component can run while the hook does not listen.
  useEffect(() => {
    const run: VisitRun = { isActive: true }
    // The record's readers see `run` as read-only.
    const opened: { run: VisitRun | undefined } = visitRecord

    opened.run = run
    onOpen?.(run)

    return () => {
      run.isActive = false
    }
  }, [visitRecord, changes, onOpen])
}
