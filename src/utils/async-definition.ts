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
  readUpdaterStart,
  type ValueSource,
} from './get-persisted-value'
import { createEntryParser, type ParseEntry } from './parse-persisted-entry'
import { createEntryFeed, type EntryFeed } from './entry-feed'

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
 *   `use-key-record-state.ts` writes them and `isSameVisit` compares them. The load, the subscription and the writes
 *   read `key`.
 * - `initialValue`: resolved at creation, because it is shown until the load lands. The readers that may see a
 *   function take it wrapped. Those are `readPersistedValue` in the load and `readUpdaterStart`.
 *   `createKeyRecord` in `async-definition.ts` writes it. The load, the replay and the writes in
 *   `async-definition.ts` read it.
 * - `readEntry`, `parseEntry`: the load's read and the parser of the definition that made the record, so a definition
 *   made during render with the same visit scope does not rerun the load or renew the subscription. `createKeyRecord`
 *   in `async-definition.ts` writes them. The load in `use-async-persisted-state.ts` uses both. The subscription and a
 *   landed write parse with `parseEntry` too.
 * - `readForWrite`: the read of a write at its turn. It settles the reports that wait in the definition that made the
 *   record, because that one hears the reports for the record's hook. `createKeyRecord` in `async-definition.ts` writes
 *   it, and the writes there call it.
 * - `feed`: the entry feed of the definition that made the record. As long as a definition made during render keeps
 *   the visit scope, the hook keeps the record and its subscription. Each render still brings a new definition with
 *   its own feed. A write for the record therefore goes through the record's feed, not the feed of the definition that
 *   writes. `createKeyRecord` in `async-definition.ts` writes it. The subscription in `use-async-persisted-state.ts`
 *   listens to its `changes`, and the load there reads its `changeCount`. The writes in `async-definition.ts` deliver
 *   through it.
 * - `confirmed`: the last value the hook knows storage to hold, or `undefined` before it knows one. In
 *   `use-async-persisted-state.ts`, `confirmValue` confirms what the load read, each changed item that the feed hands
 *   to the hook, and the initial value after a removal. A landed write of this record confirms one in `enqueue`. A
 *   change that nobody reported is confirmed only when a load or the read for another report finds it. A confirmed
 *   value keeps the record's `run` at the moment it was confirmed, which can be `undefined` or a run that has ended.
 *   For a value with a run, `shouldMatchEntry` says that the value may be older than the entry, so `trustedConfirmed`
 *   returns it only when the entry holds it. That is so when the run's load had not begun to read by then. The load
 *   also sets it for a value confirmed during its read, and clears it once it finds the value in the entry. The load
 *   and `valueAtTurn` read `confirmed` through `trustedConfirmed`. `canStartUpdater` and `replayPending` read it
 *   directly.
 * - `lastRunToRead`: the latest run whose load has begun to read the entry. The load in `use-async-persisted-state.ts`
 *   writes it, and `confirmValue` reads it.
 * - `pending`: the sets made through this record whose writes have not landed, in call order. `enqueue` adds a set
 *   and removes it once its write lands or fails. The replay and the writes read it.
 * - `latestValue`, `valueSource`: what the record shows, which is the confirmed value with `pending` replayed on it,
 *   and the confirmed value's source. A plain value replaces what came before it in the replay. An updater with no
 *   value to start from is skipped, never shown on a guess. `useKeyRecordState` in `use-key-record-state.ts` writes
 *   them when the record takes a value. The subscription reads `valueSource` to skip a change that leaves the
 *   confirmed item as it was, and `trustedConfirmed` reads it too.
 * - `run`: the field of `KeyRecord` that holds the latest run of the subscribing effect. `useStorageHandler` opens and
 *   ends a run, and the hook listens while the run is active. Each run starts a load in `use-async-persisted-state.ts`.
 *   The load applies nothing once its run has ended, or when `trustedConfirmed` returns a value. A write in `enqueue`
 *   reads the run at its turn, as `trustedConfirmed` explains. A landed or failed write shows its result even while the
 *   hook is hidden, without reading `isActive`. The record keeps its value across the hiding, and the next updater
 *   shows on it.
 */
export interface AsyncKeyRecord<T> extends KeyRecord<T> {
  readonly initialValue: T
  readonly readEntry: (onStart: () => void) => Promise<string | undefined>
  readonly readForWrite: () => Promise<string | undefined>
  readonly parseEntry: ParseEntry
  readonly feed: EntryFeed
  confirmed: { readonly value: T; readonly run: VisitRun | undefined; shouldMatchEntry: boolean } | undefined
  lastRunToRead: VisitRun | undefined
  readonly pending: LogEntry<T>[]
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
    // Not lost: the updater runs again at its write's turn, and an error there rejects its setter. Until that turn the
    // replay goes on without it.
    return value
  }
}

/**
 * Applies `entries` to `start` in order, and returns the value the record shows. A plain value replaces what came
 * before it, so the result is the last plain value with the updaters after it applied. An updater with no value to
 * start from is skipped, never shown on a guess. `hasStart` says whether `start` is such a value.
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

  show(shown, record.valueSource)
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

/** Whether `entry` holds the item that `source`, the source of a hook's value, describes for `key`. */
function holdsSource(key: string, entry: string | undefined, source: ValueSource, parseEntry: ParseEntry): boolean {
  let parsed: ReturnType<ParseEntry>

  try {
    parsed = parseEntry(entry)
  } catch {
    // Not logged here: the load logs it, or a setter rejects with it.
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
 * - While its run is active, the record gets every landed write of the definition and what the check of each report
 *   finds. So while no report waits, a write starts from the value returned here, not from a change in storage that
 *   nobody reported (#1013).
 * - The confirmed value may be older than storage, and the result is `undefined`, for four kinds of record:
 *   - A record whose run has ended gets no report and no landed write of another hook. The run ends when `<Activity>`
 *     hides the hook, when the hook unmounts, and when the hook starts another visit. A setter acts for the record of
 *     its own visit, so a hook that listens on another key does not change this.
 *   - A record whose run has confirmed nothing holds a confirmed value, if any, from before that run began. A hook that
 *     `<Activity>` shows again is in this state until its run confirms a value.
 *   - A record whose confirmed value is marked `shouldMatchEntry`, when `entry` does not hold that value. Another
 *     writer can change the entry before the run begins, and the hook does not hear of that. A check that began to read
 *     before the load can pass on an older entry than the load read.
 *   - A record that never ran may be from a render React discarded (#1068), or from a hook whose passive effects have
 *     not run yet.
 */
export function trustedConfirmed<T>(
  record: AsyncKeyRecord<T>,
  entry: string | undefined,
): AsyncKeyRecord<T>['confirmed'] {
  const { key, run, confirmed, valueSource, parseEntry } = record

  if (!run?.isActive || confirmed?.run !== run) return undefined
  if (confirmed.shouldMatchEntry && !holdsSource(key, entry, valueSource, parseEntry)) return undefined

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

  // Storing is read-merge-write on one shared entry, so overlapping writers would drop each other's keys. `turns`
  // settles once every queued write, every clear and every report check has finished, and each write and clear waits
  // for it. A load waits for `entryWrites`, which leaves out the checks queued after the last write. So a slow check
  // holds back the writes queued after it, and a load only when a write was queued after the check.
  let turns: Promise<unknown> = Promise.resolve()
  let entryWrites: Promise<unknown> = turns

  // The reports of other writers, numbered as their checks are queued. A report waits while its number is above
  // `settledCount`, and a read raises that to the count at its start. A report held on a write that fails gets its
  // number once that write has failed.
  let reportCount = 0
  let settledCount = 0
  // The number of the last reported removal.
  let lastRemoval = 0

  const readStoredEntry = async (): Promise<string | undefined> => {
    const items = await storage.get(entryKey)

    return items[entryKey]
  }

  /**
   * Reads the entry, and settles the reports that waited when the read began: the read is newer than their changes. It
   * passes the entry it found to the hooks, even when that entry is newer than the reports. When none of them still
   * waits by the answer, it passes nothing, so a read that is answered late cannot bring an older value back.
   */
  const readAndSettle = async (): Promise<string | undefined> => {
    const reportsBefore = reportCount
    const ownWritesBefore = feed.ownWriteCount()
    const stored = await readStoredEntry()

    // A definition made during render writes through this feed from a queue of its own. When such a write lands during
    // the read, the entry may be older than what the hooks show, so the read settles nothing.
    if (reportsBefore > settledCount && feed.ownWriteCount() === ownWritesBefore) {
      // Not limited to `reportsBefore`: a removal that arrived during the read hides the number of an earlier one. It is
      // passed again by the next read, which is harmless, because a reported removal always resets.
      const hasRemoval = lastRemoval > settledCount

      settledCount = reportsBefore

      // A removal goes first, because the entry that followed it can lack a hook's key.
      if (hasRemoval) feed.passChecked(undefined)
      // Without an entry there is nothing to pass: the removal that the read found brings a report of its own. The entry
      // is passed even when a removal was reported during the read, because it can be newer than that removal. A write
      // that did not start from it would replace another writer's value. An older entry shows until the removal's check.
      if (stored !== undefined) feed.passChecked(stored)
    }

    return stored
  }

  /**
   * The read of a write at its turn. A report still waits after the read when it arrived during the read, or when an own
   * write of another queue overtook the read. The entry may then hold a newer value, so the write reads again and starts
   * from that. It does so once, because another writer that keeps writing would otherwise hold back this write and every
   * write queued behind it.
   */
  const readForWrite = async (): Promise<string | undefined> => {
    const stored = await readAndSettle()

    return reportCount > settledCount ? readAndSettle() : stored
  }

  // The read starts once the writes queued before it have finished, as a load's does. A write queued later waits for
  // the check, so it computes its item after the change is passed on. Checks do not wait for each other.
  const checkReport = (reported: string | undefined): void => {
    reportCount += 1

    if (reported === undefined) lastRemoval = reportCount

    const report = reportCount
    const check = entryWrites
      .then(readAndSettle)
      // Its report still waits when an own write landed during the read. Reads again once, as `readForWrite` does.
      .then(() => (report > settledCount ? readAndSettle() : undefined))
      .catch((err: unknown) => {
        // Nothing awaits a report, so an unclaimed rejection would surface as an uncaught error. The report keeps
        // waiting, so the next check or write settles it.
        console.error("use-persisted-state: Can't read value from storage", err)
      })

    turns = turns.then(() => check)
  }

  const dropWaitingReports = (): void => {
    settledCount = reportCount
  }

  const feed = createEntryFeed(storage, entryKey, { checkReport, dropWaitingReports })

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

  /**
   * The write goes through the read and the feed of `record`, for the reasons `AsyncKeyRecord` gives. `toNewItem` gets
   * the entry the write read. `onLanded` runs once the item is stored and before the feed delivers it.
   */
  const queueEntryWrite = (
    record: Pick<AsyncKeyRecord<unknown>, 'readForWrite' | 'feed'>,
    toNewItem: (entry: string | undefined) => string,
    onLanded?: (item: string) => void,
  ): Promise<void> =>
    // Not `readEntry`: that waits for the writes ahead of it, and this write is part of that chain.
    queueTurn(async () => {
      const item = toNewItem(await record.readForWrite())

      await record.feed.writeAsync(item, async () => {
        await storage.set({ [entryKey]: item })
        onLanded?.(item)
      })
    })

  // Behind every queued write, so the entry it returns is no older than any of them. `onStart` runs just before the
  // read. Not `readAndSettle`: a load takes no turn in the queue. It could settle a report while a write is under way,
  // and that write's delivery would then replace the newer value.
  const readEntry = async (onStart: () => void): Promise<string | undefined> => {
    await entryWrites
    onStart()

    return readStoredEntry()
  }

  const createKeyRecord = <T>(initialValue: T | (() => T)): UnscopedKeyRecord<AsyncKeyRecord<T>> => {
    const resolvedInitialValue = isFunction(initialValue) ? initialValue() : initialValue

    return {
      readEntry,
      readForWrite,
      parseEntry,
      feed,
      initialValue: resolvedInitialValue,
      latestValue: resolvedInitialValue,
      valueSource: INITIAL_SOURCE,
      takenCount: 0,
      confirmed: undefined,
      lastRunToRead: undefined,
      pending: [],
    }
  }

  // The initial value is wrapped, because it was resolved with the record and can be a function itself.
  const readStart = <T>(record: AsyncKeyRecord<T>, entry: string | undefined): T =>
    readUpdaterStart<T>(record.key, () => record.initialValue, entry)

  // Queued behind earlier writes; the hook has committed another visit, so nothing shows.
  const persistUncommitted = <T>(record: AsyncKeyRecord<T>, newState: React.SetStateAction<T>): Promise<void> =>
    queueEntryWrite(record, entry => {
      // Only an updater needs the start value, and reading it parses the entry once more.
      const value = isFunction(newState) ? newState(readStart(record, entry)) : newState

      return getNewItem<T>(record.key, entry, value)
    })

  /**
   * The value `entry` writes, computed at its turn: `entry` and the pending sets before it, applied to a start value.
   *
   * The start value is what `trustedConfirmed` returns, or else what the write read, `stored`.
   */
  const valueAtTurn = <T>(record: AsyncKeyRecord<T>, entry: LogEntry<T>, stored: string | undefined): T => {
    const trusted = trustedConfirmed(record, stored)
    const start = trusted ? trusted.value : readStart(record, stored)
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
      show(newState, target.valueSource)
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
        stored => {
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
      show(replayPending(target), target.valueSource)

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
