import type { StorageChange } from '../../../src/@types/storage'
import { createChangeNotifier } from '../../../src/utils/change-notifier'
import { catchThrown } from '../../helpers/outcomes'

describe('change-notifier', function () {
  const changes = { key: { oldValue: null, newValue: 'value' } }

  test('should call the listeners after a throwing one, then rethrow its error as it is', function () {
    const notifier = createChangeNotifier()
    const listenerError = new Error('first listener failed')
    const second = vi.fn()

    notifier.onChanged.addListener(() => {
      throw listenerError
    })
    notifier.onChanged.addListener(second)

    expect(catchThrown(() => notifier.fire(changes))).toBe(listenerError)
    expect(second).toHaveBeenCalledWith(changes)
  })

  test('should throw every listener error, in listener order, when several listeners throw', function () {
    const notifier = createChangeNotifier()
    const firstError = new Error('first listener failed')
    const secondError = new Error('second listener failed')

    notifier.onChanged.addListener(() => {
      throw firstError
    })
    notifier.onChanged.addListener(() => {
      throw secondError
    })

    const thrown = catchThrown(() => notifier.fire(changes))

    expect(thrown).toBeInstanceOf(AggregateError)
    expect((thrown as AggregateError).errors).toEqual([firstError, secondError])
  })

  describe('when a listener fires another change while one is delivered', function () {
    const first = { key: { oldValue: null, newValue: 'first' } }
    const second = { key: { oldValue: 'first', newValue: 'second' } }

    type Changes = { [key: string]: StorageChange }

    // `afterNestedFire` runs right after the nested `fire` returns or throws. `nestedThrown` holds what that `fire`
    // threw.
    function addWriterOfSecondOnFirst(
      notifier: ReturnType<typeof createChangeNotifier>,
      afterNestedFire: () => void = () => {},
    ): { nestedThrown: unknown } {
      const outcome: { nestedThrown: unknown } = { nestedThrown: undefined }

      notifier.onChanged.addListener(delivered => {
        if (delivered !== first) return

        outcome.nestedThrown = catchThrown(() => notifier.fire(second))
        afterNestedFire()
      })

      return outcome
    }

    test('should deliver the changes to every listener in write order', function () {
      const notifier = createChangeNotifier()
      const third = { key: { oldValue: 'second', newValue: 'third' } }
      const writerReceived: Changes[] = []
      const laterReceived: Changes[] = []

      // Two writes queue two changes while the first is delivered, so their order is tested too.
      notifier.onChanged.addListener(delivered => {
        writerReceived.push(delivered)

        if (delivered !== first) return

        notifier.fire(second)
        notifier.fire(third)
      })
      notifier.onChanged.addListener(delivered => laterReceived.push(delivered))
      notifier.fire(first)

      expect(writerReceived).toEqual([first, second, third])
      expect(laterReceived).toEqual([first, second, third])
    })

    test('should return from the nested fire before the later listeners see its change', function () {
      const notifier = createChangeNotifier()
      const laterReceived: Changes[] = []
      let laterReceivedAtNestedReturn: Changes[] = []

      addWriterOfSecondOnFirst(notifier, () => {
        laterReceivedAtNestedReturn = [...laterReceived]
      })
      notifier.onChanged.addListener(delivered => laterReceived.push(delivered))
      notifier.fire(first)

      expect(laterReceivedAtNestedReturn).toEqual([])
      expect(laterReceived).toEqual([first, second])
    })

    test('should throw the error of the nested change from the outer fire as it is', function () {
      const notifier = createChangeNotifier()
      const listenerError = new Error('later listener failed')
      const writer = addWriterOfSecondOnFirst(notifier)

      notifier.onChanged.addListener(delivered => {
        if (delivered === second) throw listenerError
      })

      expect(catchThrown(() => notifier.fire(first))).toBe(listenerError)
      expect(writer.nestedThrown).toBeUndefined()
    })

    test('should throw the errors of every change in delivery order, as one AggregateError', function () {
      const notifier = createChangeNotifier()
      const writerError = new Error('writer failed on the first change')
      const laterFirstError = new Error('later listener failed on the first change')
      const laterSecondError = new Error('later listener failed on the second change')

      addWriterOfSecondOnFirst(notifier, () => {
        throw writerError
      })
      notifier.onChanged.addListener(delivered => {
        throw delivered === first ? laterFirstError : laterSecondError
      })

      const thrown = catchThrown(() => notifier.fire(first))

      expect(thrown).toBeInstanceOf(AggregateError)
      expect((thrown as AggregateError).errors).toEqual([writerError, laterFirstError, laterSecondError])
    })

    test('should deliver the next fire after a delivery that threw', function () {
      const notifier = createChangeNotifier()
      const received: Changes[] = []
      let shouldThrow = true

      notifier.onChanged.addListener(delivered => {
        received.push(delivered)

        if (shouldThrow) throw new Error('listener failed')
      })

      expect(catchThrown(() => notifier.fire(first))).toBeInstanceOf(Error)

      shouldThrow = false
      notifier.fire(second)

      expect(received).toEqual([first, second])
    })

    test('should deliver 100 queued changes without an error', function () {
      const notifier = createChangeNotifier()
      const received: Changes[] = []
      let writesLeft = 100

      notifier.onChanged.addListener(delivered => {
        received.push(delivered)

        if (writesLeft === 0) return

        writesLeft -= 1
        notifier.fire(second)
      })

      expect(catchThrown(() => notifier.fire(first))).toBeUndefined()
      // The first change and the 100 queued after it.
      expect(received).toHaveLength(101)
    })

    test('should stop a delivery after 100 queued changes with an error that joins the listener errors', function () {
      const notifier = createChangeNotifier()
      const received: Changes[] = []
      const endlessWriter = (delivered: Changes): void => {
        received.push(delivered)
        // Two writes per change, so the queue still holds changes when the limit is hit.
        notifier.fire(second)
        notifier.fire(second)
      }

      const listenerError = new Error('listener failed on the first change')
      const failOnFirst = (delivered: Changes): void => {
        if (delivered === first) throw listenerError
      }

      notifier.onChanged.addListener(endlessWriter)
      notifier.onChanged.addListener(failOnFirst)

      const thrown = catchThrown(() => notifier.fire(first))

      // The limit's error joins the errors of the listeners that ran before it.
      expect(thrown).toBeInstanceOf(AggregateError)

      const [firstError, limitError] = (thrown as AggregateError).errors

      expect(firstError).toBe(listenerError)
      expect((limitError as Error).message).toMatch(/wrote more than 100 changes during one delivery/)
      // The first change and the 100 queued after it.
      expect(received).toHaveLength(101)

      notifier.onChanged.removeListener(endlessWriter)
      notifier.onChanged.removeListener(failOnFirst)

      const laterReceived: Changes[] = []

      notifier.onChanged.addListener(delivered => laterReceived.push(delivered))
      notifier.fire(first)

      expect(laterReceived).toEqual([first])
    })
  })
})
