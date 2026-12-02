// Interop rule explained in ../index.mjs.
import bridge from './browser-storage.cjs'

const cjs = bridge.exports

export const local = cjs.local
export const sync = cjs.sync
export const managed = cjs.managed
