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
// one listener. The custom async storage is a new object after a hot reload, and the old one keeps its own listener.
const storagesWithListener = new WeakSet()

function appendLine(name, line) {
  lines.set(name, [...(lines.get(name) ?? NO_LINES).slice(1 - LINE_LIMIT), line])
}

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
  appendLine(name, `${name} ${line}`)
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
    // `definePersistedState` tells from this call whether the storage is asynchronous, so it stays a plain function
    // that returns the storage's result unchanged.
    get: keys => {
      const result = storage.get(keys)

      if (typeof result?.then === 'function') {
        // These handlers only read the result for the log. The library gets the storage's own promise and handles its
        // rejection, so the handlers ignore it.
        result.then(
          items => logItems(keys, items),
          () => {},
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
  for (const name of lines.keys()) appendLine(name, `failed: ${error}`)

  scheduleUpdate()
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
        example. Each kind of line means this:
      </p>
      <ul>
        <li>
          <code>get ""</code> is the one call that <code>definePersistedState</code> makes, when it is called, to tell a
          synchronous storage from an asynchronous one.
        </li>
        <li>
          <code>get</code> with a key, in a synchronous example: a hook reads its entry in its first render with a key,
          at mount or when its key changes. It reads the entry again when it subscribes.
        </li>
        <li>
          <code>get</code> with a key, in the asynchronous example: a hook reads its entry when it loads, at mount or
          when its key changes. It reads the entry again before it applies a change from another tab.
        </li>
        <li>
          <code>get</code> just before <code>set</code>: a write reads the entry first, because it replaces the whole
          entry.
        </li>
        <li>
          <code>set</code> is that write. It stores every key of the example in one entry.
        </li>
        <li>
          <code>remove</code> is <code>clearPersistedState</code> removing the entry. It reads the entry first, unless
          the last change that the definition passed to its hooks was a value.
        </li>
        <li>
          <code>change</code> is a change that the storage reported: a write or a removal in this tab, or one from
          another tab. <code>removed (old value not reported)</code> is a clear in another tab.
        </li>
        <li>
          <code>failed</code> is an uncaught error or an unhandled rejection on the page, or a rejection that the
          asynchronous example caught.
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
