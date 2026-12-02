// Interop rule explained in ../index.mjs.
import * as namespace from '../../lib/storages/local-storage.js'

const cjs = namespace.default?.__esModule ? namespace.default : namespace

export default cjs.default
