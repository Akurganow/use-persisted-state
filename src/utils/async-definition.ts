import type React from 'react'
import isFunction from '@plq/is/is-function'

import type { AsyncPersistedStateDefinition } from '../@types/hook'
import type { AsyncStorage } from '../@types/storage'

import { type AsyncDeclaration, readKind, toEntryKey, type VisitScope } from './definition'
import type { KeyRecord, UnscopedKeyRecord, VisitRun } from './use-key-record-state'
import getNewItem from './get-new-item'
import getNewValue from './get-new-value'
import {
  INITIAL_SOURCE,
  isSameStoredSource,
  readStoredItem,
  resolveStoredUpdate,
  type ValueSource,
} from './get-persisted-value'
import { createEntryParser, type ParseEntry } from './parse-persisted-entry'
import { createEntryFeed, type EntryFeed } from './entry-feed'
import type { SkipReason } from './use-storage-handler'

export type SkipCounts = { [reason in SkipReason]: number }

/**
 * A report whose check is queued and has not run. It gets the entry a write of the record read at its turn, and the
 * skip counts taken when that read started. It confirms the report if that entry passes the report's check, and says
 * whether it did.
 */
export type WaitingReport = (stored: string | undefined, skipsAtRead: SkipCounts) => boolean

/** A set made through a record whose write has not landed. An object, so two equal sets stay two entries. */
interface LogEntry<T> {
  readonly newState: React.SetStateAction<T>
  /**
   * The value its write stores, once the write has computed it at its turn. From then on the replay uses this value in
   * place of the updater, once it has a value to start from. A report of the write can arrive before the write lands,
   * and an updater must not run on its own result.
   */
  computed: { readonly value: T } | undefined
}

/**
 * A key record whose fields several files share. It keeps a log: a confirmed value, and the sets whose writes have not
 * landed. Fields, with who writes and who reads each:
 *
 * - `key`, `visitStorage`, `visitEntry`: tell visits apart, as `VisitScope` explains. `useKeyRecordState` in
 *   `use-key-record-state.ts` writes them and `isSameVisit` compares them. The writes in `async-definition.ts`
 *   read `key`.
 * - `initialValue`: resolved at creation, because it is shown until the load lands. The readers that may see a
 *   function take it wrapped. Those are `readPersistedValue` in the load and `resolveStoredUpdate`.
 *   `createKeyRecord` in `async-definition.ts` writes it. The load, the replay and the writes in
 *   `async-definition.ts` read it.
 * - `readEntry`, `readEntryInTurn`, `parseEntry`: the reads and the parser of the definition that made the record, so
 *   a definition made during render with the same visit scope does not rerun the load or renew the subscription.
 *   `createKeyRecord` in `async-definition.ts` writes them. The load in `use-async-persisted-state.ts` reads with
 *   `readEntry`, and the report check there reads with `readEntryInTurn`, so a write queued after the check waits
 *   until it has applied. Both parse with `parseEntry`, as do the subscription and a landed write.
 * - `feed`: the entry feed of the definition that made the record. As long as a definition made during render keeps
 *   the visit scope, the hook keeps the record and its subscription. Each render still brings a new definition with
 *   its own feed. A write for the record therefore goes through the record's feed, not the feed of the definition that
 *   writes. `createKeyRecord` in `async-definition.ts` writes it. The subscription in `use-async-persisted-state.ts`
 *   listens to its `changes`, and `isHeldItemChanging` there reads its `writesUnderWay`. The writes in
 *   `async-definition.ts` deliver through it.
 * - `confirmed`: the last value the hook knows storage to hold, or `undefined` before it knows one. In
 *   `use-async-persisted-state.ts`, the load, a report that passed its check and a write of the definition that the
 *   feed hands to the hook confirm a value through `confirmValue`. A landed write of this record confirms one in
 *   `enqueue`. A change that nobody reported is never confirmed. A confirmed value keeps the record's `run` at the
 *   moment it was confirmed, which can be `undefined` or a run that has ended. For a value with a run,
 *   `shouldMatchEntry` says that the run's load had not begun to read by then, so `trustedConfirmed` returns the value
 *   only when the entry holds it. The load clears it once it finds the value in the entry. The load and `valueAtTurn`
 *   read `confirmed` through `trustedConfirmed`. `canStartUpdater` and `replayPending` read it directly, and so does
 *   `handleSkippedReport` in `use-async-persisted-state.ts`.
 * - `lastRunToRead`: the latest run whose load has begun to read the entry. The load in `use-async-persisted-state.ts`
 *   writes it, and `confirmValue` reads it.
 * - `pending`: the sets made through this record whose writes have not landed, in call order. `enqueue` adds a set
 *   and removes it once its write lands or fails. The replay and the writes read it.
 * - `latestValue`, `valueSource`: what the record shows, which is the confirmed value with `pending` replayed on it,
 *   and the confirmed value's source. A plain value replaces what came before it in the replay. An updater with no
 *   value to start from is skipped, never shown on a guess. `useKeyRecordState` in `use-key-record-state.ts` writes
 *   them when the record takes a value. The subscription reads `valueSource` to skip a report of the confirmed item,
 *   and `handleSkippedReport` reads it to check such a report while a write under way changes that item. The report
 *   check and `trustedConfirmed` read it too.
 * - `skippedReportCounts`: the reports the subscription skipped, by reason. `handleSkippedReport` in
 *   `use-async-persisted-state.ts` bumps one for each call of `onSkippedReport` (`use-storage-handler.ts`). The report
 *   check in `use-async-persisted-state.ts` reads them to drop a check that such a report overtook. The load there
 *   reads them to read again when such a report overtook its read. A write copies them when its read starts, for the
 *   waiting reports it tries.
 * - `waitingReports`: the reports whose checks are queued and have not run, oldest first. The report check in
 *   `use-async-persisted-state.ts` adds one and removes it when its check runs. A write of this record in `enqueue`
 *   reads the entry at its turn, behind every write queued before it, as a check's read is. So the write tries them,
 *   newest first, on the entry it read, and removes the one that confirms.
 * - `run`: the field of `KeyRecord` that holds the latest run of the visit's effects. `useVisitRun` opens and ends a
 *   run, and the hook listens while the run is active. Each run starts a load in `use-async-persisted-state.ts`. The
 *   load and the report check there apply nothing once their run has ended. The load also applies nothing when
 *   `trustedConfirmed` returns a value. A report check needs no such test: its read takes a turn in the definition's
 *   write queue, so it sees every write of the definition that landed before it. A write in `enqueue` reads the run at
 *   its turn, as `trustedConfirmed` explains. A landed or failed write shows its result even while the hook is hidden,
 *   without reading `isActive`. The record keeps its value across the hiding, and the next updater shows on it.
 */
export interface AsyncKeyRecord<T> extends KeyRecord<T> {
  readonly initialValue: T
  readonly readEntry: <S>(start: () => S) => Promise<{ readonly entry: string | undefined; readonly started: S }>
  readonly readEntryInTurn: <S>(start: () => S, apply: (entry: string | undefined, started: S) => void) => Promise<void>
  readonly parseEntry: ParseEntry
  readonly feed: EntryFeed
  confirmed: { readonly value: T; readonly run: VisitRun | undefined; shouldMatchEntry: boolean } | undefined
  lastRunToRead: VisitRun | undefined
  readonly pending: LogEntry<T>[]
  readonly skippedReportCounts: SkipCounts
  readonly waitingReports: WaitingReport[]
}

/** Whether the record has a value for an updater to start from: a confirmed value, or a pending plain value. */
function canStartUpdater<T>(record: AsyncKeyRecord<T>): boolean {
  return record.confirmed !== undefined || record.pending.some(entry => !isFunction(entry.newState))
}

/** Runs an updater for the replay. When the updater throws, it returns `value`, so the replay skips that updater. */
function applyUpdater<T>(updater: (prevState: T) => T, value: T): T {
  try {
    return updater(value)
  } catch {
    // The updater runs again at its write's turn, and its setter rejects with the error then. Until that turn the
    // replay goes on without it.
    return value
  }
}

/**
 * Applies `entries` to `start` in order, and returns the value the record shows. A plain value replaces what came
 * before it, so the result is the last plain value with the updaters after it applied. An updater with no value to
 * start from is skipped, never shown on a guess. `hasStart` says whether `start` is such a value. The setter and the
 * write's turn run an updater outside the replay, so its error reaches the setter there.
 */
function replay<T>(start: T, hasStart: boolean, entries: readonly LogEntry<T>[]): T {
  let value = start
  let canApply = hasStart

  for (const { newState, computed } of entries) {
    if (!isFunction(newState)) {
      value = newState
      canApply = true
    } else if (canApply) {
      value = computed ? computed.value : applyUpdater(newState, value)
    }
  }

  return value
}

/**
 * Shows an updater applied to what the record shows. One that throws is not shown and still joins the log: a report
 * check may yet change the value it starts from. Its write's turn runs it again, and an error there rejects the setter.
 */
function showUpdater<T>(
  updater: (prevState: T) => T,
  record: AsyncKeyRecord<T>,
  show: (value: T, source: ValueSource) => void,
): void {
  let shown: T

  try {
    shown = updater(record.latestValue)
  } catch {
    // Not lost: the write's turn runs the updater again, as the TSDoc says.
    return
  }

  show(shown, record.valueSource.current)
}

/**
 * Confirms the newest report waiting for its check that `stored` passes, so a write starts from a reported change its
 * check has not applied yet. Only a reported change is confirmed this way.
 */
function confirmWaitingReport<T>(record: AsyncKeyRecord<T>, stored: string | undefined, skipsAtRead: SkipCounts): void {
  const { waitingReports } = record

  for (let index = waitingReports.length - 1; index >= 0; index -= 1) {
    if (waitingReports[index](stored, skipsAtRead)) {
      waitingReports.splice(index, 1)

      return
    }
  }
}

/** Replays the pending sets on the confirmed value, and returns the value the record shows. */
function replayPending<T>(record: AsyncKeyRecord<T>): T {
  const { confirmed } = record

  return confirmed ? replay(confirmed.value, true, record.pending) : replay(record.initialValue, false, record.pending)
}

/**
 * Makes `value` the record's confirmed value, and returns the value the record shows: `value` with the pending sets
 * replayed on it.
 */
export function confirmValue<T>(record: AsyncKeyRecord<T>, value: T): T {
  record.confirmed = { value, run: record.run, shouldMatchEntry: record.lastRunToRead !== record.run }

  return replayPending(record)
}

/**
 * Whether `entry` holds the item that `source` describes for `key`: the source of a storage report or of the value a
 * hook holds.
 */
export function holdsSource(
  key: string,
  entry: string | undefined,
  source: ValueSource,
  parseEntry: ParseEntry,
): boolean {
  let parsed: ReturnType<ParseEntry>

  try {
    parsed = parseEntry(entry)
  } catch {
    // Not logged here: the report of this entry or the load logs it, or a setter rejects with it.
    return false
  }

  const stored = readStoredItem(parsed, key)

  // The initial source describes an entry without the item, as a removal leaves it.
  if (stored === undefined) return source.from === 'initial'

  return isSameStoredSource(stored.source, source)
}

/**
 * The record's confirmed value, unless it may be older than storage. `entry` is what a load or a write of the record
 * has just read.
 *
 * - Every report and every landed write of the definition after the confirmation reaches the record while its run is
 *   active. So a write starts from the value returned here, not from a change in storage that nobody reported (#1013).
 * - The confirmed value may be older than storage, and the result is `undefined`, for four kinds of record:
 *   - A record whose run has ended gets no report and no landed write of another hook. The run ends when `<Activity>`
 *     hides the hook, when the hook unmounts, and when the hook starts another visit. A setter acts for the record of
 *     its own visit, so a hook that listens on another key does not change this.
 *   - A record whose run has confirmed nothing holds a confirmed value, if any, from before that run began. A hook that
 *     `<Activity>` shows again is in this state until its run confirms a value.
 *   - A record whose confirmed value is marked `shouldMatchEntry`, when `entry` does not hold that value. Another
 *     writer can change the entry before the run begins, and the hook does not hear of that.
 *   - A record that never ran may be from a render React discarded (#1068), or from a hook whose passive effects have
 *     not run yet.
 */
export function trustedConfirmed<T>(
  record: AsyncKeyRecord<T>,
  entry: string | undefined,
): AsyncKeyRecord<T>['confirmed'] {
  const { key, run, confirmed, valueSource, parseEntry } = record

  if (!run?.isActive || confirmed?.run !== run) return undefined
  if (confirmed.shouldMatchEntry && !holdsSource(key, entry, valueSource.current, parseEntry)) return undefined

  return confirmed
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
  readonly visitScope: VisitScope
  readonly createKeyRecord: <T>(initialValue: T | (() => T)) => UnscopedKeyRecord<AsyncKeyRecord<T>>
  readonly persistence: AsyncPersistence
  readonly clear: () => Promise<void>
}

export function createAsyncDefinition(name: string, storage: AsyncStorage): AsyncDefinition {
  const entryKey = toEntryKey(name)
  const visitScope: VisitScope = { visitStorage: storage, visitEntry: entryKey }

  // One parser per definition, so the hooks that share the entry parse it once. Records carry it, for the reason
  // `AsyncKeyRecord` gives.
  const parseEntry = createEntryParser()
  const feed = createEntryFeed(storage, entryKey)

  // Storing is read-merge-write on one shared entry, so overlapping writers would drop each other's keys. `turns`
  // settles once every queued write, every clear and every report check has finished, and each write and clear waits
  // for it. A load waits for `entryWrites`, which leaves out the checks queued after the last write. So a slow check
  // holds back the writes queued after it, and a load only when a write was queued after the check.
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
  const clear = (): Promise<void> => queueTurn(() => feed.clearAsync(readStoredEntry, removeEntry))

  const readStoredEntry = async (): Promise<string | undefined> => {
    const items = await storage.get(entryKey)

    return items[entryKey]
  }

  /**
   * The write goes through the feed of `record`, for the reason `AsyncKeyRecord` gives at `feed`. `toNewItem` gets the
   * entry the write read and the record's skip counts from just before that read. `onLanded` runs once the item is
   * stored and before the feed delivers it.
   */
  const queueEntryWrite = <T>(
    record: AsyncKeyRecord<T>,
    toNewItem: (entry: string | undefined, skipsAtRead: SkipCounts) => string,
    onLanded?: (item: string) => void,
  ): Promise<void> =>
    // Not `readEntry`: that waits for the writes ahead of it, and this write is part of that chain.
    queueTurn(async () => {
      const skipsAtRead = { ...record.skippedReportCounts }
      const item = toNewItem(await readStoredEntry(), skipsAtRead)

      await record.feed.writeAsync(item, async () => {
        await storage.set({ [entryKey]: item })
        onLanded?.(item)
      })
    })

  // Behind every queued write, so the entry it returns is no older than any of them. `start` runs just before the read,
  // and `started` is what it returned.
  const readEntry = async <S>(start: () => S): Promise<{ entry: string | undefined; started: S }> => {
    await entryWrites

    const started = start()

    return { entry: await readStoredEntry(), started }
  }

  // Reads as `readEntry` does, within a turn of the chain. `start` runs just before the read, and `apply` runs on the
  // entry with what `start` returned. So a write queued after the read computes its item only once `apply` has run.
  // Checks do not wait for each other.
  const readEntryInTurn = <S>(
    start: () => S,
    apply: (entry: string | undefined, started: S) => void,
  ): Promise<void> => {
    const check = entryWrites.then(async () => {
      const started = start()

      apply(await readStoredEntry(), started)
    })

    turns = turns.then(() => check).catch(() => undefined)

    return check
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
      lastRunToRead: undefined,
      pending: [],
      skippedReportCounts: { unchanged: 0, absent: 0, unparseable: 0 },
      waitingReports: [],
    }
  }

  // Queued behind earlier writes; the hook has committed another visit, so nothing shows.
  const persistUncommitted = <T>(record: AsyncKeyRecord<T>, newState: React.SetStateAction<T>): Promise<void> =>
    queueEntryWrite(record, entry =>
      getNewItem<T>(
        record.key,
        entry,
        resolveStoredUpdate<T>(record.key, () => record.initialValue, newState, entry),
      ),
    )

  /**
   * The value `entry` writes, computed at its turn: `entry` and the pending sets before it, applied to a start value.
   *
   * The start value is what `trustedConfirmed` returns, or else what the write read, `stored`.
   */
  const valueAtTurn = <T>(record: AsyncKeyRecord<T>, entry: LogEntry<T>, stored: string | undefined): T => {
    const trusted = trustedConfirmed(record, stored)
    const start = trusted
      ? trusted.value
      : resolveStoredUpdate<T>(
          record.key,
          () => record.initialValue,
          storedValue => storedValue,
          stored,
        )
    const ahead = record.pending.slice(0, record.pending.indexOf(entry))

    // Outside the replay, so an updater that throws here rejects its setter.
    return getNewValue(entry.newState, replay(start, true, ahead))
  }

  /**
   * Logs a set and queues its write. The set shows at once, unless it is an updater with no value to start from yet:
   * that one shows once the record has a value. When the write lands, the set leaves the log and the stored item
   * becomes the confirmed value. When it fails, the set leaves the log and the rest replays on the confirmed value,
   * with no read. A confirmed value and a failed set each replay the log. Before its write takes its turn, an updater
   * runs on each replay that has a value to apply it to. At that turn it runs once, unless reading storage fails first.
   * The updater must therefore be pure.
   */
  const enqueue = async <T>(
    target: AsyncKeyRecord<T>,
    newState: React.SetStateAction<T>,
    show: (value: T, source: ValueSource) => void,
  ): Promise<void> => {
    if (!isFunction(newState)) {
      show(newState, target.valueSource.current)
    } else if (canStartUpdater(target)) {
      showUpdater(newState, target, show)
    }

    const entry: LogEntry<T> = { newState, computed: undefined }
    // Safe to call twice: a decode that throws after the write landed reaches the catch below with the set gone.
    const leaveLog = (): void => {
      const index = target.pending.indexOf(entry)

      if (index !== -1) target.pending.splice(index, 1)
    }
    let written: T

    target.pending.push(entry)

    try {
      await queueEntryWrite(
        target,
        (stored, skipsAtRead) => {
          confirmWaitingReport(target, stored, skipsAtRead)
          written = valueAtTurn(target, entry, stored)
          entry.computed = { value: written }

          return getNewItem<T>(target.key, stored, written)
        },
        item => {
          leaveLog()

          // The record confirms its own landed write here, even when the feed already handed it a report of the
          // write. A record whose hook does not listen, such as a hidden one, gets no such report. The landed item is
          // decoded as a report of this write would carry it, so the subscription skips that report as unchanged, and
          // the hook shows what JSON kept of the value. When JSON drops the item, as it drops `undefined`, the hook
          // keeps the value the caller set.
          const landed = readStoredItem(target.parseEntry(item), target.key)

          show(confirmValue(target, landed ? (landed.value as T) : written), landed?.source ?? INITIAL_SOURCE)
        },
      )
    } catch (writeError) {
      // A failure before the write landed reaches here, and so does a landed item that will not decode. Once the item
      // is decoded, the delivery of a set never throws, by the invariant at `createStorageHandler`.
      leaveLog()
      show(replayPending(target), target.valueSource.current)

      throw writeError
    }
  }

  return {
    visitScope,
    createKeyRecord,
    persistence: { persistUncommitted, enqueue },
    clear,
  }
}

/** The internal definition of `declaration`, built on first use and kept on it for every later use. */
export function buildAsyncDefinitionOnce(declaration: AsyncDeclaration): AsyncDefinition {
  // Every call after the first costs two field reads and one comparison, and allocates nothing.
  declaration.built ??= createAsyncDefinition(declaration.name, declaration.storage)

  return declaration.built
}

/** For a hook of an asynchronous storage. */
export function requireAsyncDefinition(definition: AsyncPersistedStateDefinition): AsyncDefinition {
  const kind = readKind(definition)

  if (kind !== 'async') {
    throw new TypeError(
      kind === 'sync'
        ? 'use-persisted-state: useAsyncPersistedState got a definition of a synchronous storage. Use usePersistedState with it. If the storage is asynchronous, declare its get async, so definePersistedState detects it.'
        : 'use-persisted-state: useAsyncPersistedState got a value that is not a definition. Pass the result of definePersistedState(name, storage).',
    )
  }

  return buildAsyncDefinitionOnce(definition as unknown as AsyncDeclaration)
}
