import React, { useSyncExternalStore } from 'react'

const LINE_LIMIT = 50

let lines = []
let shownLines = lines
let isUpdateScheduled = false
const subscribers = new Set()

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

/**
 * Wraps a storage so that every call the library makes to it, and every change it reports, adds a line to the log.
 * Call it once at module scope: the library expects the same storage object on every render.
 */
export function logStorage(name, storage) {
  storage.onChanged.addListener(changes => {
    for (const [key, { oldValue, newValue }] of Object.entries(changes)) {
      addLine(`${name} change ${JSON.stringify(key)}: ${oldValue ?? 'nothing'} → ${newValue ?? 'removed'}`)
    }
  })

  const logItems = (keys, items) => {
    for (const key of [keys].flat()) addLine(`${name} get ${JSON.stringify(key)} → ${items[key] ?? 'nothing stored'}`)
  }

  return {
    get: keys => {
      const result = storage.get(keys)

      // The library gets the storage's own promise back and handles its rejection, so this side branch ignores it.
      if (typeof result?.then === 'function') {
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

/** Runs a button's action and logs its failure, whether it throws or rejects, so the page shows it. */
export function runAction(name, action) {
  const logFailure = error => addLine(`${name} failed: ${error}`)

  try {
    Promise.resolve(action()).catch(logFailure)
  } catch (error) {
    logFailure(error)
  }
}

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
