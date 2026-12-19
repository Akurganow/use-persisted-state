import React, { type ReactNode, useLayoutEffect, useRef } from 'react'

/**
 * Sets `value` once, in the layout effect of the commit that brings key `b`, before the hook's own layout effects run.
 * A setter that throws and one that rejects both reach `onError`.
 */
function LayoutSetter<T>({
  itemKey,
  setValue,
  value,
  onError,
}: {
  itemKey: string
  setValue: (value: T) => unknown
  value: T
  onError: (error: unknown) => void
}): null {
  const hasSet = useRef(false)

  useLayoutEffect(() => {
    if (itemKey !== 'b' || hasSet.current) return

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
 * Reads `itemKey` through `useItemState`, which calls either hook, and hands each value it shows to `onRender`. Its
 * `LayoutSetter` child sets `value` in the commit that brings key `b`.
 */
export function LayoutSetterParent<T>({
  useItemState,
  itemKey,
  value,
  onRender,
  onError,
}: {
  useItemState: (itemKey: string) => readonly [T, (value: T) => unknown]
  itemKey: string
  value: T
  onRender: (shown: T) => void
  onError: (error: unknown) => void
}): ReactNode {
  const [shown, setValue] = useItemState(itemKey)

  onRender(shown)

  return <LayoutSetter itemKey={itemKey} setValue={setValue} value={value} onError={onError} />
}
