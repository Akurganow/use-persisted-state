import type React from 'react'
import isFunction from '@plq/is/is-function'

import type { AsyncStorage } from '../@types/storage'

import { toEntryKey, type VisitScope } from './definition'
import { holdsValueTakenSince, type KeyRecord, type Rollback, type UnscopedKeyRecord } from './use-key-record-state'
import getNewItem from './get-new-item'
import { decodePersistedValue, INITIAL_SOURCE, resolveStoredUpdate, type PersistedValue } from './get-persisted-value'
import { createEntryParser, type ParseEntry } from './parse-persisted-entry'
import { createEntryFeed, type EntryFeed } from './entry-feed'
import type { SkipReason } from './use-storage-handler'

export type VisitRun = { isActive: boolean }

export type SkipCounts = { [reason in SkipReason]: number }

/**
 * A key record whose fields three files share. Fields, with who writes and who reads each:
 *
 * - `key`, `visitStorage`, `visitEntry`: tell visits apart.
 *   A deprecated factory leaves the scope empty (`KEY_ONLY_VISIT_SCOPE`). `useKeyRecordState` in
 *   `use-key-record-state.ts` writes them and `isSameVisit` compares them. The writes in `async-definition.ts`
 *   read `key`.
 * - `initialValue`: resolved at creation, because it is shown until the load lands. The readers that may see a
 *   function take it wrapped. Those are `readPersistedValue` in the load, `decodePersistedValue` in
 *   `afterFailedWrite` and `resolveStoredUpdate`. `createKeyRecord` in `async-definition.ts` writes it. The
 *   load, `afterFailedWrite` and the uncommitted and waiting writes in `async-definition.ts` read it.
 * - `readEntry`, `parseEntry`: the read and the parser of the definition that made the record, so a definition
 *   made during render does not rerun the load or renew the subscription. `createKeyRecord` in
 *   `async-definition.ts` writes them. The load and the report check in `use-async-persisted-state.ts` and
 *   `afterFailedWrite` in `async-definition.ts` read both, and the subscription reads `parseEntry`.
 * - `feed`: the entry feed of the definition that made the record. A definition made during render keeps the visit
 *   scope, so the hook keeps the record and its subscription. Each render still brings a new definition with its own
 *   feed. A write for the record therefore goes through the record's feed, not the feed of the definition that
 *   writes. `createKeyRecord` in `async-definition.ts` writes it. The subscription in `use-async-persisted-state.ts`
 *   listens to its `changes`, and the writes in `async-definition.ts` deliver through it.
 * - `latestValue`, `valueSource`: what the record holds. `createKeyRecord` writes the starting pair, and
 *   `takeValue` and `undoTake` in `use-key-record-state.ts` change it. `setValue` there reads `latestValue` as
 *   the base of a set that does not wait, and `takeSet` keeps both, so a failed set can put them back.
 *   `showStored` compares the stored item that `afterFailedWrite` reads with that kept `valueSource`, and the
 *   report check in `use-async-persisted-state.ts` reads `valueSource` too.
 * - `takenCount`, `valueTakenAt`: tell which values the record took, and when. `createKeyRecord` writes both as
 *   0. `takeValue` in `use-key-record-state.ts` writes both, and `undoTake` writes only `valueTakenAt`. `takeSet`
 *   there reads both, and the rollback guard reads `takenCount`. The load in `use-async-persisted-state.ts` and
 *   `hasTakenValue` ask through `markOf` and `holdsValueTakenSince`.
 * - `writeCount`: bumped by each set that takes a value. `persist` and `persistWaiting` in
 *   `async-definition.ts` write it. The report check in `use-async-persisted-state.ts` reads it, to drop a
 *   report a set overtook.
 * - `skippedReportCounts`: the reports the subscription skipped, by reason. `countSkippedReport` in
 *   `use-async-persisted-state.ts` bumps one for each call of `onSkippedReport` (`use-storage-handler.ts`). The report
 *   check in `use-async-persisted-state.ts` reads them to drop a check that such a report overtook. The load there
 *   reads them to read again when such a report overtook its read.
 * - `waitingCount`: sets queued on the waiting route. `persistWaiting` in `async-definition.ts` raises it and
 *   lowers it when the write ends. `shouldWait` in the same file reads it, so later sets queue behind them.
 * - `run`: opened by the load effect in `use-async-persisted-state.ts`, which also ends it on cleanup. Work a
 *   run began applies nothing once it has ended (hidden or unmounted). The report check and the load in
 *   `use-async-persisted-state.ts` and `persistWaiting` in `async-definition.ts` read it. The rollback of a
 *   failed write does not: the next updater starts from what the record holds, so the hook shows that value
 *   even while hidden.
 */
export interface AsyncKeyRecord<T> extends KeyRecord<T> {
  readonly initialValue: T
  readonly readEntry: () => Promise<string | undefined>
  readonly parseEntry: ParseEntry
  readonly feed: EntryFeed
  writeCount: number
  readonly skippedReportCounts: SkipCounts
  waitingCount: number
  run: VisitRun | undefined
}

function hasTakenValue(record: AsyncKeyRecord<unknown>): boolean {
  // 0 is the mark of a fresh record, which has taken nothing yet.
  return holdsValueTakenSince(record, 0)
}

/** The setter rejects with this when the read that rolls back its failed write fails too. */
const ROLLBACK_FAILURE = 'A storage write and the read that rolls it back both failed'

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
  afterFailedWrite: <T>(target: AsyncKeyRecord<T>, writeError: unknown, rollback: Rollback<T>) => Promise<never>
}

/** What the hooks and `clear` need of an asynchronous storage; built once, so its identity and write chain stay fixed. */
export interface AsyncDefinition {
  readonly kind: 'async'
  readonly entryKey: string
  readonly storage: AsyncStorage
  readonly visitScope: VisitScope
  readonly createKeyRecord: <T>(initialValue: T | (() => T)) => UnscopedKeyRecord<AsyncKeyRecord<T>>
  readonly persistence: AsyncPersistence
  readonly clear: () => Promise<void>
}

export function createAsyncDefinition(
  name: string,
  storage: AsyncStorage,
  scopeOverride?: VisitScope,
): AsyncDefinition {
  const entryKey = toEntryKey(name)
  const visitScope = scopeOverride ?? { visitStorage: storage, visitEntry: entryKey }

  // One parser per definition, so the hooks that share the entry parse it once. Records carry it, for the reason
  // `AsyncKeyRecord` gives.
  const parseEntry = createEntryParser()
  const feed = createEntryFeed(storage, entryKey)

  // Storing is read-merge-write on one shared entry, so overlapping writers would drop each other's keys.
  let entryWrites: Promise<unknown> = Promise.resolve()

  const removeEntry = (): Promise<void> => storage.remove(entryKey)

  const clear = (): Promise<void> => {
    // In the same chain as writes, or a queued write lands after the removal and restores what was cleared.
    const removal = entryWrites.then(async () => {
      // A backend that reports its own writes reports no removal of an absent entry, so the feed delivers none either.
      // The removal is still issued, as the caller asked. `docs/storage-api.md` names the race this read opens.
      if ((await readStoredEntry()) === undefined) return removeEntry()

      return feed.writeAsync(undefined, removeEntry)
    })

    entryWrites = removal.catch(() => undefined)

    return removal
  }

  const readStoredEntry = async (): Promise<string | undefined> => {
    const items = await storage.get(entryKey)

    return items[entryKey]
  }

  // `recordFeed` is the feed of the record the write is for, for the reason `AsyncKeyRecord` gives at `feed`.
  const queueEntryWrite = (recordFeed: EntryFeed, toNewItem: (entry: string | undefined) => string): Promise<void> => {
    // Not `readEntry`: that waits for the writes ahead of it, and this write is part of that chain.
    const write = entryWrites.then(async () => {
      const item = toNewItem(await readStoredEntry())

      await recordFeed.writeAsync(item, () => storage.set({ [entryKey]: item }))
    })

    // The chain must outlive a failed write; the rejection still reaches the caller through `write`.
    entryWrites = write.catch(() => undefined)

    return write
  }

  // Behind every queued write, so the entry it returns is no older than any of them.
  const readEntry = async (): Promise<string | undefined> => {
    await entryWrites

    return readStoredEntry()
  }

  const createKeyRecord = <T>(initialValue: T | (() => T)): UnscopedKeyRecord<AsyncKeyRecord<T>> => {
    const resolvedInitialValue = isFunction(initialValue) ? initialValue() : initialValue

    return {
      readEntry,
      parseEntry,
      feed,
      initialValue: resolvedInitialValue,
      latestValue: resolvedInitialValue,
      valueSource: { current: INITIAL_SOURCE },
      takenCount: 0,
      valueTakenAt: 0,
      writeCount: 0,
      skippedReportCounts: { unchanged: 0, absent: 0, unparseable: 0 },
      waitingCount: 0,
      run: undefined,
    }
  }

  const persist = <T>(target: AsyncKeyRecord<T>, value: T): Promise<void> => {
    target.writeCount += 1

    return queueEntryWrite(target.feed, entry => getNewItem<T>(target.key, entry, value))
  }

  // Queued behind earlier writes; no writeCount: the hook has committed another visit, so the reducer drops this record's reports.
  const persistUncommitted = <T>(record: AsyncKeyRecord<T>, newState: React.SetStateAction<T>): Promise<void> =>
    queueEntryWrite(record.feed, entry =>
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

    return queueEntryWrite(target.feed, entry => {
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

  // Shows what storage holds behind the queued writes, so a handled rejection finds the screen rolled back.
  const afterFailedWrite = async <T>(
    target: AsyncKeyRecord<T>,
    writeError: unknown,
    rollback: Rollback<T>,
  ): Promise<never> => {
    let entry: string | undefined

    try {
      entry = await target.readEntry()
    } catch (readError) {
      // The entry is unknown, so the screen goes back to the value the hook held before the set.
      rollback.undo()

      throw new AggregateError([writeError, readError], ROLLBACK_FAILURE)
    }

    let stored: PersistedValue<T>

    try {
      stored = decodePersistedValue<T>(target.key, () => target.initialValue, entry, target.parseEntry)
    } catch {
      // A failed write logs nothing. An entry that does not parse cannot say what storage holds, so the hook
      // goes back to the value it held. The setter rejects with the write error. The next load or storage
      // report logs a corrupt entry. Only the parse can throw here: the record's `initialValue` is resolved.
      rollback.undo()

      throw writeError
    }

    rollback.showStored(stored)

    throw writeError
  }

  return {
    kind: 'async',
    entryKey,
    storage,
    visitScope,
    createKeyRecord,
    // No `resolveFromStorage`: the waiting route sends an updater to storage until the record takes a value.
    // shortcut: once a discarded render has set a plain value, an updater kept from it starts from that value (#1068).
    persistence: {
      persist,
      persistUncommitted,
      waitingUpdates: {
        shouldWait: <T>(record: AsyncKeyRecord<T>, newState: React.SetStateAction<T>): boolean =>
          record.waitingCount > 0 || (!hasTakenValue(record) && isFunction(newState)),
        persistWaiting,
      },
      afterFailedWrite,
    },
    clear,
  }
}
