import { useLayoutEffect } from 'react'

/** Records what a layout effect sees on each commit, so a render with a stale value shows up. */
export function LayoutRecorder({ itemKey, value, shown }: { itemKey: string; value: number; shown: string[] }): null {
  useLayoutEffect(() => {
    shown.push(`${itemKey}=${value}`)
  }, [itemKey, value, shown])

  return null
}
