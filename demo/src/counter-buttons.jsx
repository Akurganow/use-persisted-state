import React from 'react'

/** The buttons each example shows. `clear` clears the example's definition. */
export function CounterButtons({ setCount, initialValue, clear }) {
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setCount(prevCount => prevCount - 1)
        }}
      >
        -
      </button>
      <button type="button" onClick={clear}>
        Clear
      </button>
      <button
        type="button"
        onClick={() => {
          setCount(initialValue)
        }}
      >
        Initial
      </button>
      <button
        type="button"
        onClick={() => {
          setCount(prevCount => prevCount + 1)
        }}
      >
        +
      </button>
    </>
  )
}
