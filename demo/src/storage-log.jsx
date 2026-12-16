import React, { useSyncExternalStore } from 'react'

const LINE_LIMIT = 50

let lines = []
// `useSyncExternalStore` reads this array. It must not change during a render, so it takes the new lines only in the
// microtask below.
let shownLines = lines
let isUpdateScheduled = false
const subscribers = new Set()
// Hot reload runs an example module again with the same bundled adapter. One listener per storage keeps each change on
// one line.
const storagesWithListener = new WeakSet()

function addLine(line) {
  lines = [...lines.slice(1 - LINE_LIMIT), line]

  if (isUpdateScheduled) return

  // A synchronous hook reads storage while React renders another component. An update to the log during that render
  // makes React report "Cannot update a component while rendering a different component", so the update waits for a
  // microtask.
  isUpdateScheduled = true
  queueMicrotask(() => {
    isUpdateScheduled = false
    shownLines = lines

    for (const subscriber of subscribers) subscriber()
  })
}

function describeChange({ oldValue, newValue }) {
  // The bundled adapters and the custom async storage report a clear in another tab this way, because the browser does
  // not report the old values.
  if (oldValue == null && newValue == null) return 'removed, the old value was not reported'

  return `${oldValue ?? 'nothing stored'} → ${newValue ?? 'removed'}`
}

/**
 * Wraps a storage so that every call the library makes to it, and every change it reports, adds a line to the log.
 * Call it once at module scope, next to `definePersistedState`, as the README does for a definition.
 */
export function logStorage(name, storage) {
  if (!storagesWithListener.has(storage)) {
    storagesWithListener.add(storage)
    storage.onChanged.addListener(changes => {
      for (const [key, change] of Object.entries(changes)) {
        addLine(`${name} change ${JSON.stringify(key)}: ${describeChange(change)}`)
      }
    })
  }

  const logItems = (keys, items) => {
    for (const key of [keys].flat()) addLine(`${name} get ${JSON.stringify(key)} → ${items[key] ?? 'nothing stored'}`)
  }

  return {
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
      for (const [key, value] of Object.entries(items)) addLine(`${name} set ${JSON.stringify(key)} = ${value}`)

      return storage.set(items)
    },
    remove: keys => {
      for (const key of [keys].flat()) addLine(`${name} remove ${JSON.stringify(key)}`)

      return storage.remove(keys)
    },
    onChanged: storage.onChanged,
  }
}

/** Returns a rejection handler that adds a `failed` line for the named storage. */
export function logFailure(name) {
  return error => addLine(`${name} failed: ${error}`)
}

// The synchronous examples call their setters without a `try`, as the README does, so a setter that throws reaches
// these listeners.
globalThis.addEventListener('error', event => addLine(`failed, not handled: ${event.error ?? event.message}`))
globalThis.addEventListener('unhandledrejection', event => addLine(`failed, not handled: ${event.reason}`))

function subscribe(subscriber) {
  subscribers.add(subscriber)

  return () => subscribers.delete(subscriber)
}

const getShownLines = () => shownLines

export function StorageLog() {
  const shown = useSyncExternalStore(subscribe, getShownLines)

  return (
    <section style={{ marginTop: '20px' }}>
      <h2 style={{ fontSize: '18px' }}>Storage log</h2>
      <p>
        Each line is a call that the library made to a storage, or a change that a storage reported. The log keeps the
        last {LINE_LIMIT} lines.
      </p>
      <p>
        Each <code>get ""</code> line is the one call that <code>definePersistedState</code> makes to tell a synchronous
        storage from an asynchronous one. A synchronous hook reads its entry when it renders and again when it
        subscribes. A write reads the entry before it writes. A <code>failed</code> line is an action that threw or
        rejected. The custom async storage and the <code>localStorage</code> adapter share one storage area, so a change
        from another tab shows once for each.
      </p>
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
