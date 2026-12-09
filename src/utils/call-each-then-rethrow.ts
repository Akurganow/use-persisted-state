/**
 * Calls `call` with every item, even after one throws, so one failure does not keep the later items from running.
 * It reads the next item only after the call for the previous one returns or throws. A lazy iterable can then yield
 * items that a call added. After the last item, it rethrows: a single error as it is, several as an `AggregateError`
 * in item order.
 *
 * @param message The `AggregateError` message, saying what failed.
 */
export default function callEachThenRethrow<T>(items: Iterable<T>, call: (item: T) => void, message: string): void {
  const errors: unknown[] = []

  for (const item of items) {
    try {
      call(item)
    } catch (error) {
      errors.push(error)
    }
  }

  if (errors.length === 1) throw errors[0]

  if (errors.length > 1) throw new AggregateError(errors, message)
}
