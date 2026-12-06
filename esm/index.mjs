// Hand-written ES module wrapper over the single CJS build. A second compiled
// ESM copy would duplicate the module-level listener registries, so hooks
// loaded through one module system would stop seeing writes made through the
// other. Values are re-exported through property access because Node's named
// export detection for CJS is heuristic.
//
// The build is never imported from here directly. It carries the `__esModule`
// marker, and what a default import of a flagged module yields differs by
// toolchain: Node, and webpack for strict ESM, give `module.exports`, while the
// `__esModule` convention — webpack when `.mjs` is typed `javascript/auto`,
// Babel, TypeScript's `esModuleInterop` — gives `exports.default`. The bridge
// beside this file is unflagged, so its default import is `module.exports`
// everywhere, with no probe for exports the build may not have.
import bridge from './index.cjs'

const cjs = bridge.exports

export default cjs.default
export const definePersistedState = cjs.definePersistedState
export const usePersistedState = cjs.usePersistedState
export const useAsyncPersistedState = cjs.useAsyncPersistedState
export const clearPersistedState = cjs.clearPersistedState
export const createPersistedState = cjs.createPersistedState
export const createAsyncPersistedState = cjs.createAsyncPersistedState
