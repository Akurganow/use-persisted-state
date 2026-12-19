import React, { type ReactNode, useLayoutEffect, useRef } from 'react'

/**
 * Sets `value` once, from a layout effect of the commit that brings `atKey`. As a child it runs before the hook's own
 * layout effects, so the set comes before the hook subscribes. Takes either hook's setter. A synchronous setter that
 * throws and an asynchronous one that rejects both reach `onError`.
 */
function LayoutSetter<T>({
  itemKey,
  atKey,
  setValue,
  value,
  onError,
}: {
  itemKey: string
  atKey: string
  setValue: (value: T) => unknown
  value: T
  onError: (error: unknown) => void
}): null {
  const hasSet = useRef(false)

  useLayoutEffect(() => {
    if (itemKey !== atKey || hasSet.current) return

    hasSet.current = true

    try {
      Promise.resolve(setValue(value)).catch(onError)
    } catch (error) {
      onError(error)
    }
  })

  return null
}

/**
 * Reads `itemKey` through `readState`, which calls either hook, and hands each value it shows to `onRender`. Its
 * `LayoutSetter` child sets `value` in the commit that brings key `b`.
 */
export function LayoutSetterParent<T>({
  readState,
  itemKey,
  value,
  onRender,
  onError,
}: {
  readState: (itemKey: string) => readonly [T, (value: T) => unknown]
  itemKey: string
  value: T
  onRender: (shown: T) => void
  onError: (error: unknown) => void
}): ReactNode {
  const [shown, setValue] = readState(itemKey)

  onRender(shown)

  return <LayoutSetter itemKey={itemKey} atKey="b" setValue={setValue} value={value} onError={onError} />
}
