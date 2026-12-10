import type React from 'react'
import isFunction from '@plq/is/is-function'

import type { AsyncStorage } from '../@types/storage'

import { toEntryKey, type VisitScope } from './definition'
import type { KeyRecord, UnscopedKeyRecord } from './use-key-record-state'
import getNewItem from './get-new-item'
import getNewValue from './get-new-value'
import { INITIAL_SOURCE, readStoredItem, resolveStoredUpdate, type ValueSource } from './get-persisted-value'
import { createEntryParser, type ParseEntry } from './parse-persisted-entry'
import { createEntryFeed, type EntryFeed } from './entry-feed'
import type { SkipReason } from './use-storage-handler'

export type VisitRun = { isActive: boolean }

export type SkipCounts = { [reason in SkipReason]: number }

/**
 * A set made through a record whose write has not landed. An object, so two equal sets stay two entries. Once its write
 * has computed the value it stores, `newState` gives that value, whatever it is replayed on.
 */
interface LogEntry<T> {
  newState: React.SetStateAction<T>
}

/**
 * A key record whose fields three files share. It keeps a log: a confirmed value, and the sets whose writes have not
 * landed. Fields, with who writes and who reads each:
 *
 * - `key`, `visitStorage`, `visitEntry`: tell visits apart.
 *   A deprecated factory leaves the scope empty (`KEY_ONLY_VISIT_SCOPE`). `useKeyRecordState` in
 *   `use-key-record-state.ts` writes them and `isSameVisit` compares them. The writes in `async-definition.ts`
 *   read `key`.
 * - `initialValue`: resolved at creation, because it is shown until the load lands. The readers that may see a
 *   function take it wrapped. Those are `readPersistedValue` in the load and `resolveStoredUpdate`.
 *   `createKeyRecord` in `async-definition.ts` writes it. The load, the replay and the writes in
 *   `async-definition.ts` read it.
 * - `readEntry`, `readEntryInTurn`, `parseEntry`: the reads and the parser of the definition that made the record, so
 *   a definition made during render does not rerun the load or renew the subscription. `createKeyRecord` in
 *   `async-definition.ts` writes them. The load in `use-async-persisted-state.ts` reads with `readEntry`, and the
 *   report check there reads with `readEntryInTurn`, so a write queued after the check waits until it has applied.
 *   Both parse with `parseEntry`, as do the subscription and a landed write.
 * - `feed`: the entry feed of the definition that made the record. A definition made during render keeps the visit
 *   scope, so the hook keeps the record and its subscription. Each render still brings a new definition with its own
 *   feed. A write for the record therefore goes through the record's feed, not the feed of the definition that
 *   writes. `createKeyRecord` in `async-definition.ts` writes it. The subscription in `use-async-persisted-state.ts`
 *   listens to its `changes`, and the writes in `async-definition.ts` deliver through it.
 * - `confirmed`: the last value the hook knows storage to hold, or `undefined` before it knows one. The load and a
 *   report that passed its check in `use-async-persisted-state.ts` confirm a value through `confirmValue`, and so does
 *   a landed write in `enqueue`. A change that nobody reported is never confirmed. The writes read it.
 * - `pending`: the sets made through this record whose writes have not landed, in call order. `enqueue` adds a set
 *   and removes it once its write lands or fails. The replay and the writes read it.
 * - `latestValue`, `valueSource`: what the record shows, which is the confirmed value with `pending` replayed on it,
 *   and the confirmed value's source. `useKeyRecordState` in `use-key-record-state.ts` writes them when the
 *   record takes a value. The subscription reads `valueSource`, so it skips a report of the confirmed item, and the
 *   report check reads it too.
 * - `hasBase`: whether an updater can start from `latestValue`. It is false before the hook has a value, and while
 *   the replay stops at an updater that waits for one. The replay writes it. `enqueue` reads it to decide whether to
 *   show an updater at once.
 * - `confirmedCount`, `landedCount`: bumped by each confirmed value, and by each write of this record that lands.
 *   `confirmValue` and `enqueue` write them. A load in `use-async-persisted-state.ts` that began before a
 *   confirmation applies nothing, and neither does a report check that began before a landing.
 * - `skippedReportCounts`: the reports the subscription skipped, by reason. `countSkippedReport` in
 *   `use-async-persisted-state.ts` bumps one for each call of `onSkippedReport` (`use-storage-handler.ts`). The report
 *   check in `use-async-persisted-state.ts` reads them to drop a check that such a report overtook. The load there
 *   reads them to read again when such a report overtook its read.
 * - `run`: opened by the load effect in `use-async-persisted-state.ts`, which also ends it on cleanup. Work a run
 *   began applies nothing once it has ended (hidden or unmounted). The report check and the load in
 *   `use-async-persisted-state.ts` read it. A write in `enqueue` reads whether the record ever ran. A landed or
 *   failed write does not read `isActive`: the next updater starts from what the record holds, so the hook shows
 *   that value even while hidden.
 */
export interface AsyncKeyRecord<T> extends KeyRecord<T> {
  readonly initialValue: T
  readonly readEntry: () => Promise<string | undefined>
  readonly readEntryInTurn: () => Promise<string | undefined>
  readonly parseEntry: ParseEntry
  readonly feed: EntryFeed
  confirmed: { readonly value: T } | undefined
  readonly pending: LogEntry<T>[]
  hasBase: boolean
  confirmedCount: number
  landedCount: number
  readonly skippedReportCounts: SkipCounts
  run: VisitRun | undefined
}

interface Replayed<T> {
  value: T
  hasBase: boolean
}

/** Applies `entries` to `start` in order. It stops at an updater while there is no base for it. */
function replay<T>(start: Replayed<T>, entries: readonly LogEntry<T>[]): Replayed<T> {
  let { value, hasBase } = start

  for (const { newState } of entries) {
    if (!isFunction(newState)) {
      value = newState
      hasBase = true
    } else if (!hasBase) {
      break
    } else {
      try {
        value = newState(value)
      } catch {
        // The updater runs again at its write's turn, and its setter rejects with the error then. Until that turn the
        // replay goes on without it.
      }
    }
  }

  return { value, hasBase }
}

/** Replays the pending sets on the confirmed value, and returns the value the record shows. */
function replayPending<T>(record: AsyncKeyRecord<T>): T {
  const { confirmed } = record
  const start = confirmed ? { value: confirmed.value, hasBase: true } : { value: record.initialValue, hasBase: false }
  const shown = replay(start, record.pending)

  record.hasBase = shown.hasBase

  return shown.value
}

/**
 * Makes `value` the record's confirmed value, and returns the value the record shows: `value` with the pending sets
 * replayed on it.
 */
export function confirmValue<T>(record: AsyncKeyRecord<T>, value: T): T {
  record.confirmed = { value }
  record.confirmedCount += 1

  return replayPending(record)
}

interface AsyncPersistence {
  persistUncommitted: <T>(record: AsyncKeyRecord<T>, newState: React.SetStateAction<T>) => Promise<void>
  enqueue: <T>(
    target: AsyncKeyRecord<T>,
    newState: React.SetStateAction<T>,
    show: (value: T, source: ValueSource) => void,
  ) => Promise<void>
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

  // Storing is read-merge-write on one shared entry, so overlapping writers would drop each other's keys. `turns`
  // settles once every queued write, clear and report check read has, and each write and clear waits for it.
  // `entryWrites` leaves out the check reads queued since the last write, and a load waits only for it. So a slow check
  // read holds back the writes queued after it, but no load.
  let turns: Promise<unknown> = Promise.resolve()
  let entryWrites: Promise<unknown> = turns

  const queueTurn = <R>(step: () => Promise<R>): Promise<R> => {
    const queued = turns.then(step)

    // The chain must outlive a failed step; the rejection still reaches the caller through `queued`.
    turns = queued.catch(() => undefined)
    entryWrites = turns

    return queued
  }

  const removeEntry = (): Promise<void> => storage.remove(entryKey)

  // In the same chain as writes, or a queued write lands after the removal and restores what was cleared.
  const clear = (): Promise<void> =>
    queueTurn(async () => {
      // A backend that reports its own writes reports no removal of an absent entry, so the feed delivers none either.
      // The removal is still issued, as the caller asked. `docs/storage-api.md` names the race this read opens.
      if ((await readStoredEntry()) === undefined) return removeEntry()

      return feed.writeAsync(undefined, removeEntry)
    })

  const readStoredEntry = async (): Promise<string | undefined> => {
    const items = await storage.get(entryKey)

    return items[entryKey]
  }

  /**
   * `recordFeed` is the feed of the record the write is for, for the reason `AsyncKeyRecord` gives at `feed`.
   * `onLanded` runs once the item is stored and before the feed delivers it.
   */
  const queueEntryWrite = (
    recordFeed: EntryFeed,
    toNewItem: (entry: string | undefined) => string,
    onLanded?: (item: string) => void,
  ): Promise<void> =>
    // Not `readEntry`: that waits for the writes ahead of it, and this write is part of that chain.
    queueTurn(async () => {
      const item = toNewItem(await readStoredEntry())

      await recordFeed.writeAsync(item, async () => {
        await storage.set({ [entryKey]: item })
        onLanded?.(item)
      })
    })

  // Behind every queued write, so the entry it returns is no older than any of them.
  const readEntry = async (): Promise<string | undefined> => {
    await entryWrites

    return readStoredEntry()
  }

  // As `readEntry`, and a turn of the chain as well. The caller's callback on the read runs before the turn ends,
  // because `Promise.all` settles a step after the read does. So a write queued after the read computes its item only
  // once the callback has applied what the read found.
  const readEntryInTurn = (): Promise<string | undefined> => {
    const read = entryWrites.then(readStoredEntry)

    turns = Promise.all([turns, read.catch(() => undefined)])

    return read
  }

  const createKeyRecord = <T>(initialValue: T | (() => T)): UnscopedKeyRecord<AsyncKeyRecord<T>> => {
    const resolvedInitialValue = isFunction(initialValue) ? initialValue() : initialValue

    return {
      readEntry,
      readEntryInTurn,
      parseEntry,
      feed,
      initialValue: resolvedInitialValue,
      latestValue: resolvedInitialValue,
      valueSource: { current: INITIAL_SOURCE },
      takenCount: 0,
      confirmed: undefined,
      pending: [],
      hasBase: false,
      confirmedCount: 0,
      landedCount: 0,
      skippedReportCounts: { unchanged: 0, absent: 0, unparseable: 0 },
      run: undefined,
    }
  }

  // Queued behind earlier writes; the hook has committed another visit, so nothing shows.
  const persistUncommitted = <T>(record: AsyncKeyRecord<T>, newState: React.SetStateAction<T>): Promise<void> =>
    queueEntryWrite(record.feed, entry =>
      getNewItem<T>(
        record.key,
        entry,
        resolveStoredUpdate<T>(record.key, () => record.initialValue, newState, entry),
      ),
    )

  /**
   * The value `entry` writes, computed at its turn: `entry` and the pending sets before it, applied to the confirmed
   * value. A record that never ran may be from a render React discarded (#1068), so its confirmed value may be older
   * than storage. A record without a confirmed value has nothing to start from. Both start from `stored`, what the
   * write read. A change in storage that nobody reported is never confirmed, so a loaded record never starts from it
   * (#1013).
   */
  const valueAtTurn = <T>(record: AsyncKeyRecord<T>, entry: LogEntry<T>, stored: string | undefined): T => {
    const { confirmed } = record
    const start =
      record.run && confirmed
        ? confirmed.value
        : resolveStoredUpdate<T>(
            record.key,
            () => record.initialValue,
            storedValue => storedValue,
            stored,
          )
    const ahead = record.pending.slice(0, record.pending.indexOf(entry))

    // Outside the replay, so an updater that throws here rejects its setter.
    return getNewValue(entry.newState, replay({ value: start, hasBase: true }, ahead).value)
  }

  /**
   * Logs a set and queues its write. The set shows at once, unless it is an updater with no base yet: that one shows
   * once the record has a value. When the write lands, the set leaves the log and the stored item becomes the
   * confirmed value. When it fails, the set leaves the log and the rest replays on the confirmed value, with no read.
   * The replay runs an updater again on each value confirmed while it is pending, so an updater must be pure.
   */
  const enqueue = async <T>(
    target: AsyncKeyRecord<T>,
    newState: React.SetStateAction<T>,
    show: (value: T, source: ValueSource) => void,
  ): Promise<void> => {
    // An updater that throws here rejects before it joins the log.
    if (!isFunction(newState)) {
      show(newState, target.valueSource.current)
      target.hasBase = true
    } else if (target.hasBase) {
      show(newState(target.latestValue), target.valueSource.current)
    }

    const entry: LogEntry<T> = { newState }
    const leaveLog = (): void => {
      target.pending.splice(target.pending.indexOf(entry), 1)
    }
    let written: T

    target.pending.push(entry)

    try {
      await queueEntryWrite(
        target.feed,
        stored => {
          const value = valueAtTurn(target, entry, stored)

          written = value
          // A report of this write can arrive before it lands, and the replay must not run the updater on its own result.
          entry.newState = () => value

          return getNewItem<T>(target.key, stored, value)
        },
        item => {
          leaveLog()
          target.landedCount += 1

          // Decoded as a report of this write would carry it, so the subscription skips that report as unchanged, and
          // the hook shows what JSON kept of the value. JSON drops an `undefined` item, and the writer keeps it.
          const landed = readStoredItem(target.parseEntry(item), target.key)

          show(confirmValue(target, landed ? (landed.value as T) : written), landed?.source ?? INITIAL_SOURCE)
        },
      )
    } catch (writeError) {
      // A write that fails after it landed, such as a delivery to a hook that throws, has left the log already.
      if (target.pending.includes(entry)) {
        leaveLog()
        show(replayPending(target), target.valueSource.current)
      }

      throw writeError
    }
  }

  return {
    kind: 'async',
    entryKey,
    storage,
    visitScope,
    createKeyRecord,
    persistence: { persistUncommitted, enqueue },
    clear,
  }
}
