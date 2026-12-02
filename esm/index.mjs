// Hand-written ES module wrapper over the single CJS build. A second compiled
// ESM copy would duplicate the module-level listener registries, so hooks
// loaded through one module system would stop seeing writes made through the
// other. Values are re-exported through property access because Node's named
// export detection for CJS is heuristic.
//
// A default import of CJS is not portable: Node (and webpack for strict ESM)
// give it `module.exports`, while the `__esModule` convention — webpack when
// `.mjs` is typed `javascript/auto`, Babel, TypeScript's `esModuleInterop` —
// gives it `exports.default`. The namespace is unambiguous: whichever of it or
// its `default` carries the `__esModule` marker is `module.exports`. The
// shorter `namespace.default ?? namespace` picks the factory itself under the
// convention, since `default` is then defined.
import * as namespace from '../lib/index.js'

const cjs = namespace.default?.__esModule ? namespace.default : namespace

export default cjs.default
export const createPersistedState = cjs.createPersistedState
export const createAsyncPersistedState = cjs.createAsyncPersistedState
