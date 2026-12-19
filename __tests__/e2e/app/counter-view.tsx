import React from 'react'

/** What both pages show. The tests find the count by the `status` role of `<output>`. */
export function CounterView({
  count,
  setCount,
}: {
  count: number
  setCount: (update: (previous: number) => number) => unknown
}) {
  return (
    <>
      <output>{count}</output>
      <button type="button" onClick={() => setCount(previous => previous + 1)}>
        Increment
      </button>
    </>
  )
}
