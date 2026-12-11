import * as React from 'react'
import { useState } from 'react'

// Fires: a `use` prefix on a function that calls no hook.
// biome-ignore lint/plugin/use-prefix-calls-hook: fires on a function declaration
export function useDeclaredFactory(): number {
  return 1
}

// biome-ignore lint/plugin/use-prefix-calls-hook: fires on a default export
export default function useDefaultFactory(): number {
  return 2
}

// biome-ignore lint/plugin/use-prefix-calls-hook: fires on an arrow function
export const useArrowFactory = (): number => 3

// biome-ignore lint/complexity/useArrowFunction: the fixture needs a function expression
// biome-ignore lint/plugin/use-prefix-calls-hook: fires on a function expression
export const useExpressionFactory = function (): number {
  return 4
}

// biome-ignore lint/plugin/use-prefix-calls-hook: fires because `app.use()` on a lowercase object is not a hook call
export function useMiddleware(app: { use: (handler: () => void) => void }): void {
  app.use(() => undefined)
}

// Quiet: each `use` function calls a hook, and the other names are not hook names.
export function useCounter(): number {
  const [count] = useState(0)

  return count
}

export const useMemoised = (): number => React.useMemo(() => 1, [])

export function useResolved(promise: Promise<number>): number {
  return React.use(promise)
}

export function useSplitCallee(): number {
  const [value] = React
    // A comment and a line break inside the callee must not hide the hook call from the plugin.
    .useState(0)
  return value
}

export function useDoubleCounter(): number {
  return useCounter() * 2
}

export function user(): string {
  return 'user'
}

export function useless(): boolean {
  return false
}
