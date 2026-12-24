/** Returns what `call` threw, or `undefined`, so a case can assert on the error object itself. */
export function catchThrown(call: () => unknown): unknown {
  try {
    call()
  } catch (error) {
    return error
  }

  return undefined
}
