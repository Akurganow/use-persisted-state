import React from 'react'
import createPersistedState from '../src'
import { render, renderHook, act, fireEvent } from '@testing-library/react'

import storage from '../src/storages/local-storage'
import { local as asyncStorage } from '../src/storages/browser-storage'

const [useSyncPersistedState, clearSync] = createPersistedState('test', storage)
const [useAsyncPersistedState, clearAsync] = createPersistedState('test', asyncStorage)

interface CountProps {
  initialValue: number
  testId: string
}

const Counter = ({ initialValue, testId }: CountProps) => {
  const [count] = useSyncPersistedState('count', initialValue)

  return <span data-testid={testId}>{count}</span>
}
const IncrementButton = ({ initialValue, testId }: CountProps) => {
  const [, setCount] = useSyncPersistedState('count', initialValue)

  return (
    <button type="button" onClick={() => setCount(prev => prev + 1)} data-testid={testId}>
      Test Button
    </button>
  )
}
const SetButton = ({ initialValue, testId, value }: CountProps & { value: number }) => {
  const [, setCount] = useSyncPersistedState('count', initialValue)

  return (
    <button type="button" onClick={() => setCount(value)} data-testid={testId}>
      Test Button
    </button>
  )
}
const ClearButton = ({ testId }: { testId: string }) => (
  <button type="button" onClick={() => clearSync()} data-testid={testId}>
    Clear Button
  </button>
)

describe('Integration Tests', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  test('should create async hook if provided async storage', async function () {
    const { result } = renderHook(() => useAsyncPersistedState('foo', 'bar'))
    const [, setValue] = result.current

    await act(() => expect(setValue('baz')).resolves.toBeUndefined())

    await act(() => expect(clearAsync()).resolves.toBeUndefined())
  })

  test('Component should rerender from change to local storage', () => {
    const initialValue = 0
    const testComponentId = 'test_count_component'
    const testButtonId = 'test_count_button'

    const testButton = render(<IncrementButton initialValue={initialValue} testId={testButtonId} />)
    const testComponent = render(<Counter initialValue={initialValue} testId={testComponentId} />)

    expect(testComponent.getByTestId(testComponentId)).toHaveTextContent(String(initialValue))

    act(() => fireEvent.click(testButton.getByTestId(testButtonId)))

    expect(testComponent.getByTestId(testComponentId)).toHaveTextContent(String(initialValue + 1))
  })

  test('Component should render with persisted state', () => {
    const initialValue = 0
    const testComponentId = 'test_count_component'
    const testButtonId = 'test_count_button'

    const testButton = render(<IncrementButton initialValue={initialValue} testId={testButtonId} />)

    act(() => fireEvent.click(testButton.getByTestId(testButtonId)))

    const testComponent = render(<Counter initialValue={initialValue} testId={testComponentId} />)

    expect(testComponent.getByTestId(testComponentId)).toHaveTextContent(String(initialValue + 1))
  })

  test('Should clear persisted state', () => {
    const initialValue = 0
    const testComponentId = 'test_count_component'
    const testButtonId = 'test_count_button'
    const clearButtonId = 'test_clear_button'

    const testButton = render(<IncrementButton initialValue={initialValue} testId={testButtonId} />)
    const clearButton = render(<ClearButton testId={clearButtonId} />)
    const testComponent = render(<Counter initialValue={initialValue} testId={testComponentId} />)

    expect(testComponent.getByTestId(testComponentId)).toHaveTextContent(String(initialValue))

    act(() => fireEvent.click(testButton.getByTestId(testButtonId)))

    expect(testComponent.getByTestId(testComponentId)).toHaveTextContent(String(initialValue + 1))

    act(() => fireEvent.click(clearButton.getByTestId(clearButtonId)))

    expect(testComponent.getByTestId(testComponentId)).toHaveTextContent(String(initialValue))
  })

  test('Should change state when set initial value', () => {
    const initialValue = 0
    const testComponentId = 'test_count_component'
    const testButtonId = 'test_count_button'
    const testInitialButtonId = 'test_count_initial_button'

    const testButton = render(<SetButton initialValue={initialValue} testId={testButtonId} value={initialValue + 1} />)
    const testInitialButton = render(
      <SetButton initialValue={initialValue} testId={testInitialButtonId} value={initialValue} />,
    )
    const testComponent = render(<Counter initialValue={initialValue} testId={testComponentId} />)

    expect(testComponent.getByTestId(testComponentId)).toHaveTextContent(String(initialValue))

    act(() => fireEvent.click(testButton.getByTestId(testButtonId)))

    expect(testComponent.getByTestId(testComponentId)).toHaveTextContent(String(initialValue + 1))

    act(() => fireEvent.click(testInitialButton.getByTestId(testInitialButtonId)))

    expect(testComponent.getByTestId(testComponentId)).toHaveTextContent(String(initialValue))
  })
})
