// Hand-written ES module wrapper over the single CJS build. A second compiled
// ESM copy would duplicate the module-level listener registries, so hooks
// loaded through one module system would stop seeing writes made through the
// other.
//
// The build is never imported from here directly. It carries the `__esModule`
// marker, and what a default import of a flagged module yields differs by
// toolchain: Node, and webpack for strict ESM, give `module.exports`, while the
// `__esModule` convention — webpack when `.mjs` is typed `javascript/auto`,
// Babel, TypeScript's `esModuleInterop` — gives `exports.default`. A bridge
// carries no marker, so its default import is its `module.exports` under every
// convention.
//
// Each bridge in `root/` reads `.default` from one module of the build and sets
// `module.exports` to that function. It does not re-export the module itself,
// because webpack follows `module.exports = require(…)` to the flagged build.
// The adapter bridges in `esm/storages/` take another form, which
// docs/packaging.md describes.
//
// Each line here only re-exports one bridge. So a bundler leaves out every
// bridge whose export a consumer never imports, with the modules behind it. A
// property read here would keep every bridge, because a bundler cannot drop a
// read that may run a getter.
export { default } from './root/create-persisted-state-of-either-kind.cjs'
export { default as definePersistedState } from './root/define-persisted-state.cjs'
export { default as usePersistedState } from './root/use-persisted-state.cjs'
export { default as useAsyncPersistedState } from './root/use-async-persisted-state.cjs'
export { default as clearPersistedState } from './root/clear-persisted-state.cjs'
export { default as createPersistedState } from './root/create-persisted-state.cjs'
export { default as createAsyncPersistedState } from './root/create-async-persisted-state.cjs'
