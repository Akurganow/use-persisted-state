# Packaging

The package ships **one compilation**: `lib/`, produced by `tsc` as CommonJS. Everything else in the
published tarball points at it.

That is a deliberate constraint rather than an unfinished migration. The hooks keep their shared values,
and the storage adapters their listener registries, in module-level state. A second compiled copy of the
library would carry a second set of both. A hook loaded through `import` would then stop seeing writes
made through `require` in the same tab. `esm/` therefore contains hand-written wrappers that re-export
`lib/` through small CommonJS bridges, not a second build.

For the same reason the package must **not** gain `"type": "module"` or a real dual build, and must
keep `main` and `types` for resolvers that never read `exports`. It must not declare
`sideEffects: false` either, because the storage adapters act at import. `sideEffects` lists the
adapter files instead, as
[Keeping the `sideEffects` list complete](#keeping-the-sideeffects-list-complete) describes.

## Why the wrappers are committed while `lib/` is not

They look like build output and are not: nothing in this repository generates them. `lib/` is the
build output, and it is correctly absent from git. `esm/` and `storages/` are sources that happen to
be small.

Generating them instead was measured rather than argued, before the root bridges of #1038 existed:
the generator came to 101 lines against 87 lines of wrapper. The export names cannot be read
statically out of the CommonJS build. They have to be collected at runtime, which drags in the same
global stubs the smoke test needs. It would also drop the comments that explain the constraint — the
part worth keeping.

The obvious objection is drift: add an adapter, forget its wrapper. That fails loudly. `publint` and
`attw` name the missing file, `check:smoke` catches a wrapper whose shape no longer matches the
build, `check:types` catches a declaration re-exporting a name that is gone, and `check:side-effects`
catches an adapter file that `sideEffects` does not list.

Reaching for a dual-package builder — tshy, pkgroll, unbuild, tsdown — is the one move to avoid. All
of them emit two compiled copies, which is the second set of shared values and registries this whole
layer exists to prevent.

## What resolves to what

```mermaid
flowchart LR
  consumer["import / require<br/>'@plq/use-persisted-state'"]
  imp["exports['.'].import<br/>esm/index.mjs + esm/index.d.mts"]
  req["exports['.'].require<br/>lib/index.js + lib/index.d.ts"]
  def["exports['.'].default<br/>lib/index.js"]
  bridges["esm/root/*.cjs<br/>one bridge per export"]
  build["lib/ — the single CJS compilation"]

  consumer -->|import condition| imp
  consumer -->|require condition| req
  consumer -->|neither condition| def
  imp -->|re-export| bridges
  bridges -->|require one module| build
  req --> build
  def --> build
```

| Specifier | Purpose |
| --- | --- |
| `.` and `./storages/*` | The documented entry points. Both module systems, correct types for each. |
| `./lib/storages/*` | The adapter paths that older READMEs documented. Raw CJS, no wrapper. See below. |
| `./package.json` | Required by some tooling. |

### Only the adapters stay open under `./lib`

The map names the supported entry points and the old adapter paths. Every other file under `lib/` and
`src/` is internal, so a module under `src/utils/` can change its name or its exports without breaking
a consumer.

Versions 1 to 3 also resolved `./lib`, `./lib/*` and `./src/*`. Version 4.0.0 closed them. The adapter
paths stay because consumers use them. In December 2026, 12 public repositories that use the package were
checked. Six of their seven adapter imports go through `lib/storages/`, and none imports `lib/utils/*` or
`src/*`.

The map governs only resolvers that read `exports`. Under `moduleResolution: node10`, and in bundlers that
ignore the field, every file in the tarball still resolves by its path.

`/src` stays in `files`, because `lib/index.js.map` lists `../src/index.ts` as its source.

### `import` is not nested under a `node` condition

An earlier draft of the map nested `import` inside `"node"`, on the theory that only Node needs the
wrapper. That kept the fix away from most consumers — bundlers do not match `node`, so they fell
through to `default` and got raw CJS.

That was not a neutral fallback. Rolldown (Vite 8), esbuild and webpack 5 all follow Node's interop
for a default import of a CommonJS module, so `import storage from '@plq/use-persisted-state/storages/local-storage'`
handed back `{ __esModule, default }` instead of the adapter. The documented usage was broken under every bundler
tested. Routing `import` to the wrapper for all runtimes fixes it, and cannot reintroduce the
dual-package hazard because the wrapper is not a second copy.

`smoke-consumer.mjs` locks this down: it asserts that every export of a documented entry point is the same object
through `import` and through `require`.

### The wrappers do not rely on a default import of CommonJS

What a default import of a CommonJS module yields is not portable. Node, and webpack for a module it
parses as strict ESM (its default for `.mjs`), yield `module.exports`. The `__esModule` convention
yields `exports.default` instead: webpack applies it once a rule retypes `.mjs` as `javascript/auto`
(Storybook's webpack builder ships `{ test: /\.m?js$/, type: "javascript/auto" }`), and so do Babel
and TypeScript's `esModuleInterop` emit. A wrapper written as `import cjs from '../lib/index.js'`
then re-exported `undefined` (#967).

The portable case is a default import of an **unflagged** CommonJS module, which yields
`module.exports` under every convention. Each wrapper therefore default-imports bridges, and a bridge
never carries the marker itself. The `require` cache keeps the build a single instance. The bridges
take two forms:

- **The root wrapper,** `esm/index.mjs`, re-exports the default of one bridge per export. Each bridge,
  `esm/root/<module>.cjs`, is `module.exports = require('../../lib/<module>.js').default`, so its
  default import is the one function the export names. [Bundlers leave out what a consumer does not
  use](#bundlers-leave-out-what-a-consumer-does-not-use) says why the root takes this form.
- **An adapter wrapper,** `esm/storages/<name>.mjs`, default-imports `esm/storages/<name>.cjs`, which is
  `module.exports = { exports: require('../../lib/storages/<name>.js') }`, and reads its values from
  `exports`. webpack types such an object literal with static keys as `exportsType: "default"` with
  `defaultObject: "redirect"`, and `Module.getExportsType` answers `"default-with-named"` for it in
  strict and non-strict importers alike.

Two simpler forms were measured and rejected:

- **Re-exporting the build directly,** as in `module.exports = require(…)`, makes webpack follow the
  re-export to the flagged build, so the bridge is flagged again. A root bridge reads `.default` from
  the build instead. Its `module.exports` is then a function, which webpack has no module to follow to.
- **Probing the namespace,** by importing `* as namespace` and picking whichever of it or its `default`
  carries the marker, gives correct values. But under `javascript/auto` it names a `default` export
  the browser and chrome adapters lack. webpack reports that as `export 'default' … was not found`,
  and with `exportsPresence: 'error'` or `experiments.futureDefaults` (webpack's next-major defaults)
  the build fails.

The smoke matrix's `interop:` checks compile every wrapper with TypeScript's CommonJS emit and require
the same values `require` returns, because Node alone can only exercise its own convention.

A default import of CommonJS is not portable in types either. In an ES module under `node16` or
`nodenext`, TypeScript gives it the type of the whole `module.exports`, and `export { default } from`
re-exports that type. The declarations of `local-storage` and `session-storage` therefore
take the default from `import build = require(…)`, which reads the build as CommonJS under `bundler`
too. An `import()` type with the `resolution-mode` attribute gives the same type, but needs TypeScript
5.3. `attw` does not check the type of an ES module's default. The smoke matrix's `types:` checks do,
for the entry points that `scripts/smoke-consumer/usage.ts` imports.

### The node10 stubs in `storages/`

TypeScript's `node10` resolver and older bundlers ignore `exports` and look for a real file at the
subpath. `storages/*.js` and `storages/*.d.ts` are those files. Node never reaches them — the
exports map answers first — so they are reachable only by file path, which is why the smoke matrix
loads them that way.

### A bundler must read `exports` to bundle the root entry point

`lib/` requires each `@plq/is` check from its own subpath, such as `@plq/is/is-function`. `@plq/is`
ships no file at those subpaths: only its `exports` map points at them. Bundlers that ignore
`exports`, such as webpack 4 and Browserify, cannot resolve these requires, so they cannot bundle the
package's root entry point. A consumer of the root needs a bundler that reads `exports`. The storage
adapters require no `@plq/is`, so the `storages/*` stubs still serve them. Type resolution of the
supported entry points is unaffected, because no published declaration imports `@plq/is`.

## Bundlers leave out what a consumer does not use

A consumer that imports one hook from the root should not carry the code of the other kind of storage.
Three parts of the package allow that.

- **The root wrapper reaches each module on its own.** `esm/index.mjs` never loads `lib/index.js`,
  which requires every module. Each line only re-exports the default of one bridge. A line such as
  `export const usePersistedState = bridge.exports.default` would keep every bridge in every bundle. A
  bundler cannot drop a property read, because the read may run a getter. So the read lives in the
  bridge, and a bundler leaves out the whole bridge when nothing imports its export. A new root export
  therefore adds a bridge in `esm/root/` and one re-export line in `esm/index.mjs`. Like every root
  export, it also needs its name in `src/index.ts` and `esm/index.d.mts`.
- **`definePersistedState` loads the code of neither kind.** A definition holds the kind, the storage and
  the entry key. The hook of each kind loads the store of that kind. `clearPersistedState` takes either
  kind, so it loads both stores.
- **`sideEffects` lists the files that act at import.** A bundler leaves out an unused file only when
  the list does not name it.

### Keeping the `sideEffects` list complete

**Only a storage adapter may act at import.** Every other module only declares, requires and exports.
State private to a module, such as a `WeakMap` created at its top level, counts as a declaration,
because a bundler that leaves the module out also leaves out the only code that reaches that state.
The adapters do act: the extension adapters add a listener to `onChanged` of `chrome.storage` or
`browser.storage`, and the web storage adapters read `localStorage` or `sessionStorage` of `window`.

`sideEffects` therefore names every adapter file under `lib/`, `esm/` and `storages/`, and nothing
else. A new adapter adds four entries:

- `./lib/storages/<name>.js`, the adapter;
- `./esm/storages/<name>.mjs` and `./esm/storages/<name>.cjs`, its wrapper and bridge;
- `./storages/<name>.js`, its node10 stub.

The wrapper, the bridge and the stub are listed because they load the adapter. A bundler that leaves
out a file also leaves out what only that file loads.

A missing entry fails quietly. A consumer that uses an adapter's export keeps the adapter whatever the
list says, so only an import made for its effect alone loses that effect. `check:side-effects` guards
the list. It reads the file list that `npm pack --dry-run` reports. It fails unless `sideEffects`
names exactly the `.js`, `.cjs` and `.mjs` files under `lib/storages/`, `esm/storages/` and
`storages/`. Its message names the files missing from the list and the entries that match no adapter
file. A module outside those directories that acts at import breaks the rule above, and only a review
can catch it.

## The gate

`npm run check:package` runs `scripts/check-package.mjs`, which executes every check and reports all of
them. It deliberately does not chain with `&&`, because one failed check would then hide the results of the
checks after it.

| Check | Proves |
| --- | --- |
| `check:smoke` | Packs a tarball, installs it into a throwaway consumer, and exercises the maintained public and compatibility path matrix, including shared identity where applicable and the wrappers under the `__esModule` interop convention. Type-checks `scripts/smoke-consumer/usage.ts` against the package, as an ES module and as CommonJS, under `nodenext` and `bundler`. |
| `check:types` | Type-checks the hand-written declarations in `esm/` and `storages/` against the build output. |
| `check:publint` | Common `package.json` publishing mistakes. |
| `check:attw` | That the package breaks no `attw` rule on how types match the JavaScript, per resolver. No rule covers the type of an ES module's default, and `attw` checks no wildcard entry point such as `./lib/storages/*`. |
| `check:side-effects` | That `sideEffects` names exactly the published storage adapter files. |

The smoke consumer installs `@plq/is` and the React peers from the lockfile in
`scripts/smoke-consumer/`. `check:smoke` fails if the tarball install adds or changes a package.
Update `scripts/smoke-consumer/package.json` and its lockfile when a dependency or peer range of this
package moves.

The smoke matrix is explicit, not exhaustive over wildcard exports. Add the exact path to
`scripts/smoke-consumer.mjs` for every compatibility or deep-import specifier a change affects.
Compare the base and changed revisions from clean checkouts: run `npm run build` followed by
`npm run check:package` in each. `tsc` does not remove stale ignored `lib/` files, so an in-place
rebuild can leave deleted output in the packed tarball and produce a false green.
