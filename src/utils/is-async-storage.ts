import isAsyncFunction from '@plq/is/is-async-function'
import isPromise from '@plq/is/is-promise'
import type { AsyncStorage, Storage } from '../@types/storage'

/**
 * Tells the kind of a storage from its `get`, and never calls `set` or `remove`. When `get` is not declared `async`,
 * `get('')` runs once, side effects included, and its result is discarded.
 */
export default function isAsyncStorage(storage: Storage | AsyncStorage): storage is AsyncStorage {
  // An `async` declaration is the one form of asyncness visible without a call.
  if (isAsyncFunction(storage.get)) return true

  // A plain function returning a promise is a valid `AsyncStorage`, and only a call tells it from a sync get.
  let probe: unknown

  try {
    probe = storage.get('')
  } catch {
    // Deferred, not swallowed: definitions are created at module scope, where a throw takes the import down.
    return false
  }

  if (!isPromise(probe)) return false

  // An unclaimed rejection terminates the process on Node, so the discarded probe still has to be claimed.
  probe.then(undefined, () => undefined)

  return true
}
