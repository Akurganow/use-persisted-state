import React, { useSyncExternalStore } from 'react'

const LINE_LIMIT = 50
const NO_LINES = []

// The lines of each storage, by the name given to `logStorage`. A failed line goes to every storage, so each example
// shows the failures with its own calls.
const lines = new Map()
// `useSyncExternalStore` reads this snapshot. The snapshot must not change during a render, so it takes the new lines
// only in the microtask below.
let shownLines = new Map()
let isUpdateScheduled = false
const subscribers = new Set()
// A hot reload runs an example module again. The bundled adapters keep their identity, so this guard gives each of them
// one listener. The custom async storage is a new object after a hot reload. The old one keeps its own listener.
const storagesWithListener = new WeakSet()

function scheduleUpdate() {
  if (isUpdateScheduled) return

  // A synchronous hook reads storage while React renders another component. An update to the log during that render
  // makes React report "Cannot update a component while rendering a different component", so the update waits for a
  // microtask.
  isUpdateScheduled = true
  queueMicrotask(() => {
    isUpdateScheduled = false
    shownLines = new Map(lines)

    for (const subscriber of subscribers) subscriber()
  })
}

function addLine(name, line) {
  lines.set(name, [...lines.get(name).slice(1 - LINE_LIMIT), line])
  scheduleUpdate()
}

function describeChange({ oldValue, newValue }) {
  // The bundled adapters and the custom async storage report a clear in another tab this way, because the browser does
  // not report the old values.
  if (oldValue == null && newValue == null) return 'removed (old value not reported)'

  return `${oldValue ?? 'nothing stored'} → ${newValue ?? 'removed'}`
}

/**
 * Wraps a storage so that every call the library makes to it, and every change it reports, adds a line to the log.
 * Call it once at module scope, next to `definePersistedState`.
 */
export function logStorage(name, storage) {
  // `addLine` needs an entry for the name. The entry also lets a failed line reach this storage's log before the
  // library first calls the storage.
  if (!lines.has(name)) lines.set(name, NO_LINES)

  if (!storagesWithListener.has(storage)) {
    storagesWithListener.add(storage)
    storage.onChanged.addListener(changes => {
      for (const [key, change] of Object.entries(changes)) {
        addLine(name, `change ${JSON.stringify(key)}: ${describeChange(change)}`)
      }
    })
  }

  const logItems = (keys, items) => {
    for (const key of [keys].flat()) addLine(name, `get ${JSON.stringify(key)} → ${items[key] ?? 'nothing stored'}`)
  }

  return {
    // `definePersistedState` calls `get('')` once and reads its return value to tell whether the storage is
    // asynchronous. This wrapper returns the storage's result unchanged. A wrapper that always returned a promise would
    // make the library treat a synchronous storage as asynchronous.
    get: keys => {
      const result = storage.get(keys)

      if (typeof result?.then === 'function') {
        // These handlers only read the result for the log. The library gets the storage's own promise and handles its
        // rejection. A hook's load reports a rejected read only to the console, so the log shows the rejection too.
        result.then(
          items => logItems(keys, items),
          error => {
            for (const key of [keys].flat()) addLine(name, `get ${JSON.stringify(key)} → failed: ${error}`)
          },
        )
      } else {
        logItems(keys, result)
      }

      return result
    },
    set: items => {
      for (const [key, value] of Object.entries(items)) addLine(name, `set ${JSON.stringify(key)} = ${value}`)

      return storage.set(items)
    },
    remove: keys => {
      for (const key of [keys].flat()) addLine(name, `remove ${JSON.stringify(key)}`)

      return storage.remove(keys)
    },
    onChanged: storage.onChanged,
  }
}

/** Adds a `failed` line to the log of every storage. */
export function logFailure(error) {
  for (const name of lines.keys()) addLine(name, `failed: ${error}`)
}

// The synchronous examples call their setters without a `try`, as the README does, so a setter that throws reaches
// these listeners.
globalThis.addEventListener('error', event => logFailure(event.error ?? event.message))
globalThis.addEventListener('unhandledrejection', event => logFailure(event.reason))

function subscribe(subscriber) {
  subscribers.add(subscriber)

  return () => subscribers.delete(subscriber)
}

/** Shows the log of one storage: its calls, its reported changes and every failed line. */
export function StorageLog({ storageName }) {
  const shown = useSyncExternalStore(subscribe, () => shownLines.get(storageName) ?? NO_LINES)

  return (
    <section style={{ marginTop: '20px' }}>
      <h2 style={{ fontSize: '18px' }}>Storage log</h2>
      <p>
        The log shows the calls and changes of the open example's storage. It keeps the last {LINE_LIMIT} lines for each
        example. A <code>failed</code> line appears in the log of every example.
      </p>
      <ul>
        <li>
          <code>get ""</code>: each call of <code>definePersistedState</code> makes this call once, to tell a
          synchronous storage from an asynchronous one.
        </li>
        <li>
          <code>get</code> with a key, in the Local Storage and Session Storage examples: a hook reads its entry in its
          first render with a key, at mount or when its key changes. It reads the entry again when it subscribes.
        </li>
        <li>
          <code>get</code> with a key, in the Async Storage example: a hook reads its entry when it loads, at mount or
          when its key changes. It reads the entry again before it applies a change from another tab.
        </li>
        <li>
          <code>get</code> just before <code>set</code>: a write reads the entry first, because it replaces the whole
          entry.
        </li>
        <li>
          <code>set</code>: a write stores the example's whole entry. The entry is one object with a value for each key
          that was written since the last clear, such as <code>count</code>.
        </li>
        <li>
          <code>remove</code>: <code>clearPersistedState</code> removes the example's entry. It reads the entry first,
          so a <code>get</code> comes just before the <code>remove</code>. It skips the read when the last change that
          the example received was a stored value, as after a click on <code>+</code>. Opening the example again resets
          this.
        </li>
        <li>
          <code>change</code>: the storage reported a write or a removal. In the Local Storage and Async Storage
          examples the storage also reports the changes that another tab makes. It reports them for every key of its
          storage area, so a change to the other example's entry shows here too.
        </li>
        <li>
          <code>removed (old value not reported)</code>: another tab cleared the storage area. The browser does not
          report the values that the clear removed.
        </li>
        <li>
          <code>failed</code>: the page had an uncaught error or an unhandled rejection, or the Async Storage example
          caught a rejection. A <code>get</code> line of the Async Storage example ends with <code>failed</code> when
          the read rejects.
        </li>
      </ul>
      <pre
        style={{
          margin: 0,
          padding: '12px',
          minHeight: '1.5em',
          backgroundColor: '#f8f9fa',
          border: '1px solid #dee2e6',
          borderRadius: '4px',
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-all',
        }}
      >
        <code>{shown.join('\n')}</code>
      </pre>
    </section>
  )
}
