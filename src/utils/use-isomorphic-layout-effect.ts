import { useEffect, useLayoutEffect } from 'react'

/** `useLayoutEffect` where there is a DOM; `useEffect` on the server, where layout effects never run and React warns. */
const useIsomorphicLayoutEffect = typeof globalThis.window === 'undefined' ? useEffect : useLayoutEffect

export default useIsomorphicLayoutEffect
