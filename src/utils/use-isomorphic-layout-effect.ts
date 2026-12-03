import { useEffect, useLayoutEffect } from 'react'

/** `useLayoutEffect` where there is a `window`; `useEffect` where there is none, as on a server, where layout effects never run and React before 19 warns. */
const useIsomorphicLayoutEffect = typeof globalThis.window === 'undefined' ? useEffect : useLayoutEffect

export default useIsomorphicLayoutEffect
