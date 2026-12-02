// Interop rule explained in ../index.mjs.
import * as namespace from '../../lib/storages/browser-storage.js'

const cjs = namespace.default?.__esModule ? namespace.default : namespace

export const local = cjs.local
export const sync = cjs.sync
export const managed = cjs.managed
