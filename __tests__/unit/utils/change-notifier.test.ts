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
})
