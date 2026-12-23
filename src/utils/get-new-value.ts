import type React from 'react'
import isFunction from '@plq/is/is-function'

export default function <T>(newState: React.SetStateAction<T>, state: T): T {
  return isFunction(newState) ? newState(state) : newState
}
