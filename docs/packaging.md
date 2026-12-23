# Packaging

The package ships **one compilation**: `lib/`, produced by `tsc` as CommonJS. Everything else in the
published tarball points at it.

That is a deliberate constraint rather than an unfinished migration. The storage adapters keep their
listener registries in module-level state, so a second compiled copy of the library would carry a
second registry: a hook loaded through `import` would stop seeing writes made through `require` in the
same tab. `esm/` therefore contains hand-written wrappers that re-export `lib/` through small CommonJS
bridges, not a second build.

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
of them emit two compiled copies, which is the second registry this whole layer exists to prevent.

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
| `./lib` and `./lib/*` | The paths older READMEs documented. Frozen: raw CJS, no wrapper. |
| `./src` and `./src/*` | Compatibility only, not a supported entry point. See below. |
| `./package.json` | Required by some tooling. |

### The rule the map follows

**The map keeps resolving every path a consumer can import.** Before this change the package had no
`exports` field at all, so every path inside the published tarball resolved for every consumer. An
`exports` field is the first thing capable of taking one of those away, and taking away a path
someone imports would be a regression introduced by the very mechanism added to prevent regressions.

That is a principle about importable paths, not a claim that nothing in the tarball changed
reachability, and the difference is measured rather than asserted. Packing both versions, installing
each into a throwaway consumer and resolving every published file as a specifier: without the map all
83 files resolve; with it, 74 of 111 do not, and 50 of those 74 shipped before — 32 `.map` files, 16
`.d.ts` files, `LICENSE` and `README.md`.

Not one of the 50 is a specifier anybody writes, which is where the principle holds. `exports`
governs specifier resolution, not file access: every one of those files is still in the tarball and
still readable by path. Source maps are fetched by relative URL from the emitted `.js`, declarations
reach TypeScript through the `types` condition in the map, and `LICENSE` and `README.md` are read
from the package directory by tooling that never resolves them as specifiers. No broken consumer has
been produced.

The narrowing is confined to resolvers that implement `exports` — `node16` and `bundler`. Under
`moduleResolution: node`/`node10` nothing narrows at all, because that resolver never reads the
field.

That rule decides both awkward cases below — `./lib/*` and `./src/*` — and it decides them the same
way, which is the point. Closing either one is a future major's work, announced as such. The map is
what makes that possible at all; today there is no mechanism.

### `import` is not nested under a `node` condition

An earlier draft of the map nested `import` inside `"node"`, on the theory that only Node needs the
wrapper. That kept the fix away from most consumers — bundlers do not match `node`, so they fell
through to `default` and got raw CJS.

That was not a neutral fallback. Rolldown (Vite 8), esbuild and webpack 5 all follow Node's interop
for a default import of a CommonJS module, so `import createPersistedState from '@plq/use-persisted-state'`
handed back `module.exports` — an object, not the function — and
`import storage from '@plq/use-persisted-state/storages/local-storage'` handed back
`{ __esModule, default }` instead of the adapter. The documented usage was broken under every bundler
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
re-exports that type. The declarations of the root, `local-storage` and `session-storage` therefore
take the default from `import build = require(…)`, which reads the build as CommonJS under `bundler`
too. An `import()` type with the `resolution-mode` attribute gives the same type, but needs TypeScript
5.3. `attw` does not check the type of an ES module's default. The smoke matrix's `types:` checks do,
for the entry points that `scripts/smoke-consumer/usage.ts` imports.

### `./lib/*` stays open, including the internal utilities

`"./lib/*": "./lib/*.js"` exposes every module under `lib/`, `lib/utils/` included. That is the rule
above applied literally: `require('@plq/use-persisted-state/lib/utils/is-async-storage')` resolves on
the released 1.3.0, so the map keeps it resolving.

The risk of leaving them open is low. The adapters keep their routing in closures; an outside caller
cannot obtain those objects, and removing a route with a foreign object is a no-op. The worst a
consumer achieves is subscribing to their own events that nothing addresses.

**The cost is real and points upstream.** Every module that lands in `lib/` — internal helpers included
— gets a path that consumers can import from the moment it ships. A later change to its exports then
breaks a consumer that imports them. That is an argument against adding modules under `src/utils/`
without need, not an argument against the map. The map is also what makes a deliberate, announced
closure possible at a future major; without it there is no mechanism at all.

**Version 3.0.0 keeps the pattern, but not the old call shapes of the internal utilities.** The
`./lib/*` pattern stays in the map. `lib/utils/get-persisted-value`, `lib/utils/extension-storage`,
`lib/utils/storage-event-router` and `lib/utils/use-storage-handler` changed their exports or parameters.
Version 3.0.0 also deleted `lib/utils/use-isomorphic-layout-effect`. That path no longer resolves
although the map is unchanged, which is an exception to the rule above. The
[migration section of the README](../README.md#migrating-from-2x) names these changes.

**One reason for keeping it open has since gone.** `Storage` and `AsyncStorage` used to live only
under `lib/@types/`, so the README sent every TypeScript consumer writing an adapter into `lib/`, and
the path was documented rather than merely historical. The entry point exports the contract types
now, and every surviving mention of a `lib/` path marks it as a legacy path that still resolves
rather than as the way in; no example reaches for one. That changes no decision here — the rule
above turns on what resolves today, not on what is documented — but the case for the pattern is one
argument shorter, and a future major closing it has one less thing to replace first.

An allowlist — replacing the pattern with one entry per module that exists today — would freeze the
surface at its current members while keeping every path that resolves today. It was not taken: it
turns the map into a hand-maintained list that has to track build output, which is the same drift the
wrapper declarations were rewritten to eliminate, and it fails by silently hiding a module someone
meant to publish. It also only half-closes anything, since `node10` resolvers and bundlers that ignore
`exports` still reach the files in the tarball.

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

### `./src/*` is kept for compatibility, and is not a supported entry point

`files` has always shipped `/src`, so `@plq/use-persisted-state/src/index.ts` resolved before this
map existed. Omitting it made that path fail with `ERR_PACKAGE_PATH_NOT_EXPORTED` — the same
narrowing rejected for `./lib/*`, so the same rule applies and the entries are present.

**Being in the map is not a promise.** The argument against exporting sources stands and is the
reason for this paragraph: a map entry is easy to read as a supported entry point, and if it were
one, renaming a file under `src/` would become a breaking change. It is not one. No README example,
no document and no type points a consumer at `./src/*`; the supported surface is `.` and
`./storages/*`. The entries exist so that people who found the path before this release do not have
their build broken by a change advertised as compatible, and closing them is a future major's job.

`/src` stays in `files` independently of any of this, because `lib/index.js.map` lists
`../src/index.ts` as its source. Source maps never needed the map entry: `.map` files are resolved by
file path relative to the emitted JavaScript, and `exports` plays no part in that.

`smoke-consumer.mjs` asserts that `src/index.ts` and `src/@types/storage.ts` still resolve from a
packed tarball. Resolution only — whether a given runtime can execute TypeScript is not something the
exports map decides.

## Bundlers leave out what a consumer does not use

A consumer that imports one hook from the root should carry neither the deprecated factories nor the
hook and the definition code of the other kind. Three parts of the package allow that.

- **The root wrapper reaches each module on its own.** `esm/index.mjs` never loads `lib/index.js`,
  which requires every module. Each line only re-exports the default of one bridge. A line such as
  `export const usePersistedState = bridge.exports.default` would keep every bridge in every bundle. A
  bundler cannot drop a property read, because the read may run a getter. So the read lives in the
  bridge, and a bundler leaves out the whole bridge when nothing imports its export. A new root export
  therefore adds a bridge in `esm/root/` and one re-export line in `esm/index.mjs`. Like every root
  export, it also needs its name in `src/index.ts` and `esm/index.d.mts`.
- **`definePersistedState` loads the code of neither kind.** It detects the kind and returns the kind,
  the name and the storage. The first hook or clear that gets the definition fills in the internal
  definition, which stays on the definition object: a new one, or one that a synchronous hook already
  has for the same storage and name. So the hooks and `clearPersistedState` share one write queue and
  one listener registry per definition. `createAsyncPersistedState` builds its internal definition at
  once. `clearPersistedState` takes either kind, so it loads the code of both.
- **`sideEffects` lists the files that act at import.** A bundler leaves out an unused file only when
  the list does not name it.

The change for #1038 was measured with esbuild 0.28.2, Rollup 4.70.2 and webpack 5.113.0. A root
import of `definePersistedState` and `usePersistedState` with the local storage adapter shrank by 22.8%
to 22.9% gzipped. The asynchronous counterpart shrank by 9.3% to 10.7%.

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

The TypeScript sources of the adapters, `src/storages/*.ts`, are not listed, although `./src/*` still
resolves for compatibility. A bundler that compiles them may therefore leave out an adapter imported
there for its effect alone. `./src/*` is not a supported entry point, as described above.

A missing entry fails quietly. A consumer that uses an adapter's export keeps the adapter whatever the
list says, so only an import made for its effect alone loses that effect. `check:side-effects` guards
the list. It reads the file list that `npm pack --dry-run` reports. It fails unless `sideEffects`
names exactly the `.js`, `.cjs` and `.mjs` files under `lib/storages/`, `esm/storages/` and
`storages/`. Its message names the files missing from the list and the entries that match no adapter
file. A module outside those directories that acts at import breaks the rule above, and only a review
can catch it.

## The gate

`npm run check:package` runs `scripts/check-package.mjs`, which executes every check and reports all of
them. It deliberately does not chain with `&&`: attw exits non-zero for a reason the build cannot fix
(below), and while the checks were chained the smoke matrix — the only one that resolves maintained
public and compatibility paths from the packed package — never ran.

| Check | Proves |
| --- | --- |
| `check:smoke` | Packs a tarball, installs it into a throwaway consumer, and exercises the maintained public and compatibility path matrix, including shared identity where applicable and the wrappers under the `__esModule` interop convention. Type-checks `scripts/smoke-consumer/usage.ts` against the package, as an ES module and as CommonJS, under `nodenext` and `bundler`. |
| `check:types` | Type-checks the hand-written declarations in `esm/` and `storages/` against the build output. |
| `check:publint` | Common `package.json` publishing mistakes. |
| `check:attw` | That the package breaks no `attw` rule on how types match the JavaScript, per resolver. No rule covers the type of an ES module's default. |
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

### Why attw excludes the `./lib` entry point

`check:attw` runs with `--exclude-entrypoints lib`, and `attw` checks no wildcard entry point, such as
`./lib/*` and `./src/*`. Every other entry point is checked with the full rule set, and all of them
are green on `node10`, `node16` from CJS, `node16` from ESM, and `bundler`.

Without the exclusion, `attw` reports two rules for `./lib`:

- **`CJSOnlyExportsDefault`** — `tsc` emits `exports.__esModule = true` plus `exports.default` without
  also assigning `module.exports`, so a default import needs `.default`.
- **`NamedExports`** — `tsc` emits the named exports through `Object.defineProperty` getters, which
  Node's static analysis cannot see, so ESM named imports from this path fail at runtime.

Both are properties of the CommonJS shape `tsc` produces. Changing either one changes what `require()`
returns, which breaks every existing consumer — so they cannot be fixed here, and were already red on
`main` before the wrappers existed. `./lib` is the frozen legacy path; the smoke matrix pins its
current behaviour (`assertLegacyIdentity`) precisely so it keeps working unchanged.

The exclusion is scoped to that one entry point rather than done with `--ignore-rules`, so the same two
rules stay enforced for every other entry point `attw` checks. If the map sends `import` of the root
or a web storage adapter to the build, attw goes red.
