# Changelog

## [4.0.0-next.1](https://github.com/Akurganow/use-persisted-state/compare/v4.0.0-next.0...v4.0.0-next.1) (2026-12-25)

### Bug Fixes

* keep function state when another key changes ([#1137](https://github.com/Akurganow/use-persisted-state/issues/1137)) ([ce928dc](https://github.com/Akurganow/use-persisted-state/commit/ce928dc9548bf8ac783d39aa288f201245d6a1e5))

## [4.0.0-next.0](https://github.com/Akurganow/use-persisted-state/compare/v3.0.4...v4.0.0-next.0) (2026-12-24)

### ⚠ BREAKING CHANGES

* `useAsyncPersistedState` returns three elements, `[value, setValue, { isLoading }]`.
* A set inside `startTransition` shows at once, so it no longer keeps the previous screen while the next one loads.
* A storage has to hold a change before it reports it, because the hooks read the entry again on every report.
* After a clear or a removal, a hook shows the first initial value it got for its key. It ignores a later one, as `useState` does.
* Only the package root, `storages/*`, `lib/storages/*` and `package.json` can be imported. Every other path under `lib` and every path under `src` is closed.
* The bundled web storage adapters report each storage event once, with the value that storage holds now. When a key was written again before the event of its removal arrives, the adapters no longer report the removal first.
* The default export, `createPersistedState`, `createAsyncPersistedState` and the type `PersistedState` are removed. Use `definePersistedState` with `usePersistedState` or `useAsyncPersistedState`.

### Features

* share one store between hooks of an entry ([#1130](https://github.com/Akurganow/use-persisted-state/issues/1130)), closes [#1018](https://github.com/Akurganow/use-persisted-state/issues/1018) [#1120](https://github.com/Akurganow/use-persisted-state/issues/1120)

## [3.0.4](https://github.com/Akurganow/use-persisted-state/compare/v3.0.3...v3.0.4) (2026-12-24)

### Bug Fixes

* give the hooks a nested change at once ([#1124](https://github.com/Akurganow/use-persisted-state/issues/1124)) ([120e853](https://github.com/Akurganow/use-persisted-state/commit/120e8538540bd96e2d5aa068bb58a82efc525285)), references [#1123](https://github.com/Akurganow/use-persisted-state/issues/1123)
* start an updater from another hook's write at mount ([#1127](https://github.com/Akurganow/use-persisted-state/issues/1127)) ([c1c91d9](https://github.com/Akurganow/use-persisted-state/commit/c1c91d9400e15e162382413177997d7af27f91c8)), references [#1100](https://github.com/Akurganow/use-persisted-state/issues/1100)

## [3.0.3](https://github.com/Akurganow/use-persisted-state/compare/v3.0.2...v3.0.3) (2026-12-23)

### Bug Fixes

* keep a landed undefined when a storage listener throws ([#1122](https://github.com/Akurganow/use-persisted-state/issues/1122)) ([487f0ff](https://github.com/Akurganow/use-persisted-state/commit/487f0ff0f102bf51927032e4771559c7dba5d4b4)), closes [#1112](https://github.com/Akurganow/use-persisted-state/issues/1112)

## [3.0.2](https://github.com/Akurganow/use-persisted-state/compare/v3.0.1...v3.0.2) (2026-12-23)

### Bug Fixes

* fit the README examples to the npm page ([#1121](https://github.com/Akurganow/use-persisted-state/issues/1121)) ([cffbe95](https://github.com/Akurganow/use-persisted-state/commit/cffbe95f57b07537a907b8c96775b145b3f8e78c))

## [3.0.1](https://github.com/Akurganow/use-persisted-state/compare/v3.0.0...v3.0.1) (2026-12-23)

### Bug Fixes

* replace README examples that lose stored data ([#1119](https://github.com/Akurganow/use-persisted-state/issues/1119)) ([5d652ef](https://github.com/Akurganow/use-persisted-state/commit/5d652ef41c9ab6642eb2a2d217ac9fd8287ea1c9))

## [3.0.0](https://github.com/Akurganow/use-persisted-state/compare/v2.0.1...v3.0.0) (2026-12-23)

### ⚠ BREAKING CHANGES

* `UsePersistedState<T>` now types the synchronous hook,
  whose setter returns `void`. Type an asynchronous hook with the new
  `UseAsyncPersistedState<T>`. The default export and the factories
  return these narrower types. When the storage of the named
  `createPersistedState` returns a promise from `get` or `remove`, its
  hook or `clear` throws a `TypeError`. The default export,
  `createPersistedState` and `createAsyncPersistedState` are deprecated.
  Use `definePersistedState` with `usePersistedState` or
  `useAsyncPersistedState`.
* a bundled adapter now calls every change listener even after
  one throws. When several throw, it rethrows an `AggregateError` of their errors
  in listener order, where it rethrew the first listener's error before. A direct
  multi-key write to a web storage adapter that fails partway notifies the keys
  that landed. When that notification throws too, it throws an `AggregateError`
  with the write error first.
* a component can call a deprecated factory during
  render with a new name or another storage. Its hook now shows, follows
  and writes the entry of that name in that storage. In 2.x the hook went
  on writing the entry it started with, and the asynchronous hook went on
  showing the value of that entry. A factory called during render with a
  storage object created on every render now makes its hook throw "Maximum
  update depth exceeded". Create the storage once.
* a component that calls a deprecated factory of a synchronous
  storage during render no longer reads its entry again on every render. The hook
  misses a value that the storage did not report, for example one that code in the
  same tab wrote with `localStorage.setItem`, and its next updater replaces that
  value. A hook created at module scope always did so.
* a custom storage's `onChanged.removeListener` must do
  nothing for a listener that is not registered. The hooks no longer ask
  `hasListener` before removing their listener on cleanup.
* an async updater can run more than once per set. The hook
  runs it to show it, and at its write's turn. While it is pending, the hook also
  runs it when it takes a newer stored value and when another set fails. A write
  queued after a report check waits for that check's read. A landed write shows
  the stored item, also while `<Activity>` hides the hook.
* a failed write rolls back. A synchronous hook shows the
  value it held before the set, and the setter throws. An asynchronous hook drops
  the set and replays its other pending sets on the last value it knows storage to
  hold, and the setter rejects with the write error. Version 2 left the failed
  value on screen. To keep the user's input, catch the setter's error and keep
  that input in your own state.
* on a storage that does not report its own changes, a set
  and a clear now reach every hook of the definition. A set of a value that JSON
  omits, such as `undefined`, still does not. The hook that made the set then
  shows the value decoded from JSON, so a `Date` becomes a string. In 2.x a clear
  left those hooks on their old value.
* a write made inside a storage change listener now
  reaches the later listeners after the change being delivered. The outer
  write throws the errors that listeners throw on the nested change, and
  the nested write throws none. A listener that writes more than 100
  changes during one delivery now makes the outer write throw an Error,
  where the old recursion overflowed the stack with a RangeError. Catch
  listener errors around the outer write, and stop writing from a listener
  once the entry holds what it wants.
* clearPersistedState reads the entry before it removes
  it, unless the last change the definition passed to its hooks was a value.
  A read that fails removes nothing, and a synchronous storage whose
  get returns a promise makes it throw before any removal is issued.
  Inside a change listener of a bundled web storage adapter, a clear
  through a definition throws what that definition's hooks threw while
  they reset. Several hook errors arrive as one AggregateError, which
  sits inside the outer one when other listeners threw too.
* On an asynchronous backend, an updater given before
  the hook has a value for its key, at mount or after a key change, waits
  for storage and starts from what it holds, or from initialValue when it
  holds nothing. It is shown once the hook has a value, not at once.
  Sets made while it waits apply in call order. If reading storage fails,
  the waiting set is not shown and its promise rejects.
* On an asynchronous backend, setting the primitive value a
  hook already holds can run the component once more; its children and
  effects still do not run. A key change can cost one more commit. An
  updater given to a setter for a key the hook does not show runs after
  the factory's earlier writes have landed, and starts from storage or
  from that key's initialValue, not from the hook's memory.
* requires React 19 or later and Node 24 or later. The
  `react-dom` peer dependency is removed. On React 16.8 to 18, use
  version 2. In a renderer with no `window`, such as Ink, two of the
  hooks' internal effects now run as layout effects instead of passive
  ones. The package expects a modern browser and uses current built-ins
  such as `Object.hasOwn` without polyfills.
* the bundled web storage adapters check a `storage` event
  for a key against what the area holds. When the event names its `storageArea`,
  they report a removal if the event carries no value. They then report the value
  the area holds now, if it holds one. They ignore an event that names no area and
  does not match what the area holds. Before you synthesize an event, write its
  `newValue` to the area, or remove the key for a removal.
* the local-storage and session-storage adapters are inert
  without a `window`. They read back nothing and discard every write, even where
  the runtime defines `localStorage` or `sessionStorage`. Node 26.10.0 defines
  `sessionStorage`, and `localStorage` with `--localstorage-file`. Tests that
  stub only those globals need a DOM environment such as jsdom.
* the root entry point now needs a bundler that reads
  `exports`. Webpack 4 and Browserify can no longer bundle it.
* five modules under `lib/utils/` change in 3.0.0.
  `lib/utils/get-persisted-value` has no default export, and its
  `readPersistedValue` requires a parser. `lib/utils/use-storage-handler` takes
  the hook's record in place of the key, and takes no `storageKey`, `storage` or
  `valueSource` argument. It requires an options object with `parseEntry` and
  `changes`, which can hold `readEntry`.
  `lib/utils/extension-storage` has no `createListenerRegistry`. A route of
  `lib/utils/storage-event-router` has `fireKeyed` in place of `fire`.
  `lib/utils/use-isomorphic-layout-effect` is gone, so its path no longer
  resolves.

### Features

* add a module-level hook API and deprecate the factories ([#1041](https://github.com/Akurganow/use-persisted-state/issues/1041)), closes [#1001](https://github.com/Akurganow/use-persisted-state/issues/1001) [#1002](https://github.com/Akurganow/use-persisted-state/issues/1002) [#1004](https://github.com/Akurganow/use-persisted-state/issues/1004), references [#1020](https://github.com/Akurganow/use-persisted-state/issues/1020)
* require React 19 and Node 24 ([#1037](https://github.com/Akurganow/use-persisted-state/issues/1037)), closes [#994](https://github.com/Akurganow/use-persisted-state/issues/994), references [#996](https://github.com/Akurganow/use-persisted-state/issues/996) [#1003](https://github.com/Akurganow/use-persisted-state/issues/1003) [#1007](https://github.com/Akurganow/use-persisted-state/issues/1007) [#1022](https://github.com/Akurganow/use-persisted-state/issues/1022) [#994](https://github.com/Akurganow/use-persisted-state/issues/994) [#996](https://github.com/Akurganow/use-persisted-state/issues/996) [#1003](https://github.com/Akurganow/use-persisted-state/issues/1003) [#1007](https://github.com/Akurganow/use-persisted-state/issues/1007)

### Bug Fixes

* check another writer's change once per definition ([#1110](https://github.com/Akurganow/use-persisted-state/issues/1110)) ([637276a](https://github.com/Akurganow/use-persisted-state/commit/637276ad9432099608993814728eca3500ff9265)), references [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)
* decide a clear by the hooks' last change ([#1076](https://github.com/Akurganow/use-persisted-state/issues/1076)) ([63b2979](https://github.com/Akurganow/use-persisted-state/commit/63b297947349f86cfdf86b56f4249ee9b2f95e51)), closes [#1074](https://github.com/Akurganow/use-persisted-state/issues/1074), references [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)
* deliver a storage change to hooks before other listeners ([#1070](https://github.com/Akurganow/use-persisted-state/issues/1070)) ([592101a](https://github.com/Akurganow/use-persisted-state/commit/592101aaab793f4867b065dd27f24ae732fadd60)), closes [#1060](https://github.com/Akurganow/use-persisted-state/issues/1060), references [#1056](https://github.com/Akurganow/use-persisted-state/issues/1056) [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)
* deliver changes to storage listeners in write order ([#1059](https://github.com/Akurganow/use-persisted-state/issues/1059)), closes [#1056](https://github.com/Akurganow/use-persisted-state/issues/1056), references [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)
* deliver own writes and removals to hooks ([#1073](https://github.com/Akurganow/use-persisted-state/issues/1073)), closes [#1063](https://github.com/Akurganow/use-persisted-state/issues/1063), references [#1063](https://github.com/Akurganow/use-persisted-state/issues/1063) [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)
* drop a report check that a later skipped report overtook ([#1066](https://github.com/Akurganow/use-persisted-state/issues/1066)) ([d018438](https://github.com/Akurganow/use-persisted-state/commit/d0184383a922d63f2c2ad65230e444f324fabf18)), closes [#1042](https://github.com/Akurganow/use-persisted-state/issues/1042), references [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)
* drop a storage event whose value the area no longer holds ([#1075](https://github.com/Akurganow/use-persisted-state/issues/1075)) ([355fb6d](https://github.com/Akurganow/use-persisted-state/commit/355fb6d49cc4d3ecb4d44ff7534df605ccd9808d)), closes [#1072](https://github.com/Akurganow/use-persisted-state/issues/1072), references [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)
* follow the new name or storage of a deprecated factory ([#1094](https://github.com/Akurganow/use-persisted-state/issues/1094)), references [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)
* give default exports their real type under nodenext ([#1106](https://github.com/Akurganow/use-persisted-state/issues/1106)) ([e5ea0fd](https://github.com/Akurganow/use-persisted-state/commit/e5ea0fd5da3031106a224ddf612cd8a9b14b5f2c)), references [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)
* keep another tab's value between two late storage events ([#1111](https://github.com/Akurganow/use-persisted-state/issues/1111)) ([9d7962b](https://github.com/Akurganow/use-persisted-state/commit/9d7962b321ea44b9ccce17790feeaf911bf14e38)), references [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)
* keep async hook state as a log of sets ([#1077](https://github.com/Akurganow/use-persisted-state/issues/1077)) ([996dfc9](https://github.com/Akurganow/use-persisted-state/commit/996dfc9a25b853949aa1122ed3ea09a9b3e3c367)), closes [#1071](https://github.com/Akurganow/use-persisted-state/issues/1071) [#1068](https://github.com/Akurganow/use-persisted-state/issues/1068), references [#1071](https://github.com/Akurganow/use-persisted-state/issues/1071) [#1068](https://github.com/Akurganow/use-persisted-state/issues/1068) [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)
* keep one subscription when a definition is made during render ([#1101](https://github.com/Akurganow/use-persisted-state/issues/1101)) ([0c77805](https://github.com/Akurganow/use-persisted-state/commit/0c778051cd689912f78b2304bfefb019ff31821d)), references [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)
* keep other writers' changes that cross a slow async write ([#1108](https://github.com/Akurganow/use-persisted-state/issues/1108)) ([ba30dba](https://github.com/Akurganow/use-persisted-state/commit/ba30dbad19d178dbacb87179c3659f18e029db32)), references [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)
* keep the async hook on its committed key, and start early updaters from storage ([#1013](https://github.com/Akurganow/use-persisted-state/issues/1013)) ([0010fec](https://github.com/Akurganow/use-persisted-state/commit/0010fecc27c1b2616ee02056240e072361c6c000)), references [#991](https://github.com/Akurganow/use-persisted-state/issues/991) [#991](https://github.com/Akurganow/use-persisted-state/issues/991)
* keep web storage adapters inert without a window or storage access ([#1054](https://github.com/Akurganow/use-persisted-state/issues/1054)), closes [#999](https://github.com/Akurganow/use-persisted-state/issues/999), references [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)
* keep web storage listeners in step when a write or listener throws ([#1055](https://github.com/Akurganow/use-persisted-state/issues/1055)), closes [#1006](https://github.com/Akurganow/use-persisted-state/issues/1006), references [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)
* leave a toJSON function out of the entry ([#1079](https://github.com/Akurganow/use-persisted-state/issues/1079)) ([3e787ea](https://github.com/Akurganow/use-persisted-state/commit/3e787eaa6983ea8816239b4924bf478bb7054871)), closes [#1078](https://github.com/Akurganow/use-persisted-state/issues/1078), references [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)
* read the entry again when a skipped report overtakes the async load ([#1067](https://github.com/Akurganow/use-persisted-state/issues/1067)) ([1441722](https://github.com/Akurganow/use-persisted-state/commit/14417227a39d788c7cedb0daa0967dc0963b8151)), closes [#1065](https://github.com/Akurganow/use-persisted-state/issues/1065), references [#1065](https://github.com/Akurganow/use-persisted-state/issues/1065) [#1065](https://github.com/Akurganow/use-persisted-state/issues/1065) [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)
* recognise an async storage built from Vitest mocks ([#1057](https://github.com/Akurganow/use-persisted-state/issues/1057)) ([1854ea0](https://github.com/Akurganow/use-persisted-state/commit/1854ea0fdb2d6c19580728944295c2b330387cca)), closes [#1044](https://github.com/Akurganow/use-persisted-state/issues/1044), references [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)
* reset sync hooks after a clear they learned of late ([#1107](https://github.com/Akurganow/use-persisted-state/issues/1107)) ([160d0cd](https://github.com/Akurganow/use-persisted-state/commit/160d0cd542923cc97f25cd6c3fef3c7e1ff62dd3)), references [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)
* roll back a failed write on both hooks ([#1062](https://github.com/Akurganow/use-persisted-state/issues/1062)), closes [#1011](https://github.com/Akurganow/use-persisted-state/issues/1011) [#1014](https://github.com/Akurganow/use-persisted-state/issues/1014) [#993](https://github.com/Akurganow/use-persisted-state/issues/993), references [#1011](https://github.com/Akurganow/use-persisted-state/issues/1011) [#1014](https://github.com/Akurganow/use-persisted-state/issues/1014) [#993](https://github.com/Akurganow/use-persisted-state/issues/993) [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)
* route a setter kept from a discarded render by when it is called ([#1069](https://github.com/Akurganow/use-persisted-state/issues/1069)) ([25466b1](https://github.com/Akurganow/use-persisted-state/commit/25466b1d7bea813908962501a1ccf92a6745e1a4)), closes [#992](https://github.com/Akurganow/use-persisted-state/issues/992) [#1012](https://github.com/Akurganow/use-persisted-state/issues/1012), references [#992](https://github.com/Akurganow/use-persisted-state/issues/992) [#1012](https://github.com/Akurganow/use-persisted-state/issues/1012) [#992](https://github.com/Akurganow/use-persisted-state/issues/992) [#995](https://github.com/Akurganow/use-persisted-state/issues/995) [#997](https://github.com/Akurganow/use-persisted-state/issues/997) [#1011](https://github.com/Akurganow/use-persisted-state/issues/1011) [#1014](https://github.com/Akurganow/use-persisted-state/issues/1014) [#995](https://github.com/Akurganow/use-persisted-state/issues/995) [#1068](https://github.com/Akurganow/use-persisted-state/issues/1068) [#995](https://github.com/Akurganow/use-persisted-state/issues/995) [#997](https://github.com/Akurganow/use-persisted-state/issues/997) [#1068](https://github.com/Akurganow/use-persisted-state/issues/1068) [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)
* start an updater from storage when its hook does not listen ([#1095](https://github.com/Akurganow/use-persisted-state/issues/1095)) ([ce7dd74](https://github.com/Akurganow/use-persisted-state/commit/ce7dd74b105b50452ffa2bb5159e85ddf10c409b)), references [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)

### Performance Improvements

* import each @plq/is check from its own subpath ([#1053](https://github.com/Akurganow/use-persisted-state/issues/1053)), closes [#1029](https://github.com/Akurganow/use-persisted-state/issues/1029), references [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)
* let bundlers drop the root exports a consumer does not use ([#1087](https://github.com/Akurganow/use-persisted-state/issues/1087)) ([0813ab7](https://github.com/Akurganow/use-persisted-state/commit/0813ab78495a09e72c71ed74b54815438fa9bb0a)), closes [#1038](https://github.com/Akurganow/use-persisted-state/issues/1038), references [#1038](https://github.com/Akurganow/use-persisted-state/issues/1038) [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)
* parse a shared entry once per definition, not once per hook ([#1061](https://github.com/Akurganow/use-persisted-state/issues/1061)) ([07e7e56](https://github.com/Akurganow/use-persisted-state/commit/07e7e56a219ea36af36ccd6e76c84079b93c3c95)), closes [#1005](https://github.com/Akurganow/use-persisted-state/issues/1005), references [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)
* serialize a stored item once per entry, not once per hook ([#1064](https://github.com/Akurganow/use-persisted-state/issues/1064)) ([a9400e3](https://github.com/Akurganow/use-persisted-state/commit/a9400e30a323a07d5ec70ac0b204d972c03c0b00)), closes [#1058](https://github.com/Akurganow/use-persisted-state/issues/1058), references [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)

### Code Refactoring

* drop the old call shapes of internal helpers ([#1093](https://github.com/Akurganow/use-persisted-state/issues/1093)), references [#1037](https://github.com/Akurganow/use-persisted-state/issues/1037) [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)

### Tests

* close the coverage gaps from [#1015](https://github.com/Akurganow/use-persisted-state/issues/1015), [#1000](https://github.com/Akurganow/use-persisted-state/issues/1000) and [#1007](https://github.com/Akurganow/use-persisted-state/issues/1007) ([#1035](https://github.com/Akurganow/use-persisted-state/issues/1035)), references [#1034](https://github.com/Akurganow/use-persisted-state/issues/1034)

## [2.0.1](https://github.com/Akurganow/use-persisted-state/compare/v2.0.0...v2.0.1) (2026-12-22)

### Bug Fixes

* keep others' writes when a sync hook's updater runs after unmount ([#1102](https://github.com/Akurganow/use-persisted-state/issues/1102)) ([38594cc](https://github.com/Akurganow/use-persisted-state/commit/38594cc5b455abbaa4bea5dbfdd0ecd3b3a9be02)), references [#1027](https://github.com/Akurganow/use-persisted-state/issues/1027)

## [2.0.0](https://github.com/Akurganow/use-persisted-state/compare/v1.4.10...v2.0.0) (2026-12-03)

### ⚠ BREAKING CHANGES

* the sync hook restores the contract that it follows
  its current key, with these observable changes: each key change costs
  one extra commit; setting an unchanged value calls the component
  function once, where it cost no call before; a setter kept for a key
  the hook has not committed resolves against storage and the
  `initialValue` given with that key; a setter kept from an earlier visit
  and called from a descendant's or an earlier sibling's layout effect,
  in the commit that returns to its key, can store a different value than
  on 1.4.x ([#991](https://github.com/Akurganow/use-persisted-state/issues/991)).

### Bug Fixes

* keep the sync hook on its committed key across discarded renders and stale setters ([#990](https://github.com/Akurganow/use-persisted-state/issues/990)) ([a8b61d0](https://github.com/Akurganow/use-persisted-state/commit/a8b61d0437e76b772e32739fe2cd062c876780c4)), references [991-#997](https://github.com/991-/issues/997) [#991](https://github.com/Akurganow/use-persisted-state/issues/991)

## [1.4.10](https://github.com/Akurganow/use-persisted-state/compare/v1.4.9...v1.4.10) (2026-12-02)

### Bug Fixes

* keep the async hook on its current key and on what storage holds ([#989](https://github.com/Akurganow/use-persisted-state/issues/989)) ([fc00cd4](https://github.com/Akurganow/use-persisted-state/commit/fc00cd43651ff772faa5d727bae2875ae5ccc355)), references [#953](https://github.com/Akurganow/use-persisted-state/issues/953)

## [1.4.9](https://github.com/Akurganow/use-persisted-state/compare/v1.4.8...v1.4.9) (2026-12-02)

### Bug Fixes

* catch writes made before a hook subscribes and keep untouched values stable ([#988](https://github.com/Akurganow/use-persisted-state/issues/988)) ([1a6116c](https://github.com/Akurganow/use-persisted-state/commit/1a6116c1f5b8cce9477572d598f61611dc620b4f)), references [#953](https://github.com/Akurganow/use-persisted-state/issues/953)

## [1.4.8](https://github.com/Akurganow/use-persisted-state/compare/v1.4.7...v1.4.8) (2026-12-02)

### Bug Fixes

* call browser.storage areas through their own object ([#987](https://github.com/Akurganow/use-persisted-state/issues/987)) ([620db05](https://github.com/Akurganow/use-persisted-state/commit/620db055744fe9e663ee898d8c18a57767019b46))

## [1.4.7](https://github.com/Akurganow/use-persisted-state/compare/v1.4.6...v1.4.7) (2026-12-02)

### Bug Fixes

* reset hooks when another tab clears web storage ([#986](https://github.com/Akurganow/use-persisted-state/issues/986)) ([531648a](https://github.com/Akurganow/use-persisted-state/commit/531648a41fc2d701cf73e0ca945e0868302a075b))

## [1.4.6](https://github.com/Akurganow/use-persisted-state/compare/v1.4.5...v1.4.6) (2026-12-02)

### Bug Fixes

* make the esm wrappers independent of default-import interop ([#983](https://github.com/Akurganow/use-persisted-state/issues/983)) ([0b28de0](https://github.com/Akurganow/use-persisted-state/commit/0b28de057bb678339a7f90d9bd26a9cc6694da58)), closes [#967](https://github.com/Akurganow/use-persisted-state/issues/967)

## [1.4.5](https://github.com/Akurganow/use-persisted-state/compare/v1.4.4...v1.4.5) (2026-08-01)

### Bug Fixes

* keep a caller-supplied __proto__ key in adapter maps ([8bbefba](https://github.com/Akurganow/use-persisted-state/commit/8bbefbafe7b260a771618973348cc3be6ed44361))
* name this library in the error a write propagates ([3c1ff0d](https://github.com/Akurganow/use-persisted-state/commit/3c1ff0db598a9524f010653a47a617ebf2ce9bf7))
* propagate storage write failures ([cc91f26](https://github.com/Akurganow/use-persisted-state/commit/cc91f26da63bfaf2d153857cd8046113fcec114d))
* reset state for every removal event ([a9c62e5](https://github.com/Akurganow/use-persisted-state/commit/a9c62e518cf1049cd021003b48ca9f895d21e8fd))
* stop reporting a removal that removed nothing ([061dd82](https://github.com/Akurganow/use-persisted-state/commit/061dd82e5358518d16134af8d7def455af4e8b01))
* validate shared storage entries ([8509594](https://github.com/Akurganow/use-persisted-state/commit/85095942faca965be4d4cf9babad9f60b3cbb6f9))

## [1.4.4](https://github.com/Akurganow/use-persisted-state/compare/v1.4.3...v1.4.4) (2026-08-01)

### Bug Fixes

* use each async key's initial value ([cc98333](https://github.com/Akurganow/use-persisted-state/commit/cc98333ceb7360ae215fdcc8574c81d135fc99c8))

## [1.4.3](https://github.com/Akurganow/use-persisted-state/compare/v1.4.2...v1.4.3) (2026-08-01)

### Bug Fixes

* apply all storage change events ([8074da0](https://github.com/Akurganow/use-persisted-state/commit/8074da04d82646295cc55d05ee764ae13d5bdde1))

## [1.4.2](https://github.com/Akurganow/use-persisted-state/compare/v1.4.1...v1.4.2) (2026-08-01)

### Bug Fixes

* **chrome-storage:** call chrome.storage in its promise form ([864c759](https://github.com/Akurganow/use-persisted-state/commit/864c7595e6e9a2cff7dd1edffddfdf0539f11001))

## [1.4.1](https://github.com/Akurganow/use-persisted-state/compare/v1.4.0...v1.4.1) (2026-08-01)

### Bug Fixes

* order clear() with the writes queued on the same entry ([8d47ef7](https://github.com/Akurganow/use-persisted-state/commit/8d47ef714b7496b9b6f3453a9e22bccbae0b1f1b))
* refuse a write onto a storage entry that cannot be read ([16a33c1](https://github.com/Akurganow/use-persisted-state/commit/16a33c1b3e1504d490ad1e0bac196c5b7bd8c7ad))
* stop concurrent writes on one entry from losing each other ([8af2d12](https://github.com/Akurganow/use-persisted-state/commit/8af2d12c3c08ff26f7ae41e3f2ddf9f26902d5ce))

## [1.4.0](https://github.com/Akurganow/use-persisted-state/compare/v1.3.0...v1.4.0) (2026-07-31)

### Features

* export the storage contract types from the entry point ([608bfaa](https://github.com/Akurganow/use-persisted-state/commit/608bfaaac780d4ddcee78eec51bb1a5bccef1396))
* publish an exports map with ESM wrappers and node10 stubs ([8ed128e](https://github.com/Akurganow/use-persisted-state/commit/8ed128e78c1f2b831496e159a6e6d626817bbed7))

### Bug Fixes

* **chrome-storage:** narrow storage values at the adapter boundary ([fc0ca97](https://github.com/Akurganow/use-persisted-state/commit/fc0ca973be770714f876bbd68934242e035eaea1))
* correct the author name and funding links ([f85a29f](https://github.com/Akurganow/use-persisted-state/commit/f85a29f615a55311407b483fe1ae00c7aa12cc6a))
* drop the storage-read state nothing branches on ([3084f5e](https://github.com/Akurganow/use-persisted-state/commit/3084f5e4d19af872a1827c84472eea1ddaf42755))
* handle a rejected read on the asynchronous mount path ([4203ac2](https://github.com/Akurganow/use-persisted-state/commit/4203ac205ceff90d2ca3c6bee4939aae55a5d065))
* isolate web storage adapter listeners and make imports SSR-safe ([6710aef](https://github.com/Akurganow/use-persisted-state/commit/6710aefee8a45689497ae4415a74ffa1ada1361e))
* keep an empty string a stored value in the web storage adapter ([94932d9](https://github.com/Akurganow/use-persisted-state/commit/94932d9a13e19451ea616632e5cee82f6c358383))
* point the author contact at a live address ([6ec8f96](https://github.com/Akurganow/use-persisted-state/commit/6ec8f96f5f84a64d832780d2e8955bb875f8703c))
* probe a storage's get as a method of that storage ([ebf48a2](https://github.com/Akurganow/use-persisted-state/commit/ebf48a282d0a2709740216f196c908c1aa383179))
* read a foreign entry that is not a keyed object without throwing ([a5ede4f](https://github.com/Akurganow/use-persisted-state/commit/a5ede4f59b84050cd91fbf46b3c79edc51eb9d40))
* require a storage's members to be callable to call it asynchronous ([7349787](https://github.com/Akurganow/use-persisted-state/commit/73497875f0d6978ddc3f7472c74f293a63adec26))
* restore the initial value the hook has now when an entry is removed ([48b5cc0](https://github.com/Akurganow/use-persisted-state/commit/48b5cc07156f22927e7e1ab5ebc04e57ed3d10fa))
* return a persisted null and stop isAsyncStorage writing to storage ([bdd9ec0](https://github.com/Akurganow/use-persisted-state/commit/bdd9ec07ce53624128edfa7657f5486e4d592a8d))
* stop the hook overwriting its own state and reading storage on every render ([256f06d](https://github.com/Akurganow/use-persisted-state/commit/256f06dce7dace4ebc6698795a79846baeeb0343))
* **storages:** ignore storage areas the library does not track ([c4b3c9f](https://github.com/Akurganow/use-persisted-state/commit/c4b3c9f3222ad47c01f2885a6e5bdbf19c81bfb0)), references [#938](https://github.com/Akurganow/use-persisted-state/issues/938)

### Behaviour note: `NaN` and `Infinity`

A stored `NaN` or `Infinity` now reads back as `null` instead of falling back to the initial value.

`JSON.stringify` writes `null`, `NaN` and `Infinity` all as `null`, so the read side cannot tell
them apart. Returning the initial value for `null` was what stopped a genuinely stored `null` from
round-tripping, and fixing that necessarily gives up the fallback for the other two.

This ships in a minor release deliberately. A `NaN` or an `Infinity` reaching storage is a defect in
the calling code; the old fallback did not repair it, it only hid it. If your code can produce
either, guard the value before writing it.

## [1.3.0](https://github.com/Akurganow/use-persisted-state/compare/v1.2.0...v1.3.0) (2025-08-02)

### Features

* add React 19 support and update dependencies ([a6122cf](https://github.com/Akurganow/use-persisted-state/commit/a6122cfbb82a144a8d7e4d246293661312bc81ea))

### Bug Fixes

* address code review comments ([af06897](https://github.com/Akurganow/use-persisted-state/commit/af06897da7114b886c7f0c934bde6dab988a8e96))
* repair examples with interactive controls ([68bfe40](https://github.com/Akurganow/use-persisted-state/commit/68bfe401aa77f8dc27aa13508b9ae4d85881221c))
* resolve TypeScript compatibility issues and update dependencies ([e9944af](https://github.com/Akurganow/use-persisted-state/commit/e9944af4031c046939073a055baf6aa48bea3f1f))
* Support falsy values ([6ef9b63](https://github.com/Akurganow/use-persisted-state/commit/6ef9b631858b9f7c3959a2d96f5bee272abf9295))

## [1.2.0](https://github.com/Akurganow/use-persisted-state/compare/v1.1.5...v1.2.0) (2023-10-09)


### Features

* Move is checks to external package ([a7f7732](https://github.com/Akurganow/use-persisted-state/commit/a7f77328b1fd86ea716143b385d8b3ba18300961))

## [1.1.5](https://github.com/Akurganow/use-persisted-state/compare/v1.1.4...v1.1.5) (2023-10-08)


### Bug Fixes

* package.json peerDependencies and engines ([5e48a2f](https://github.com/Akurganow/use-persisted-state/commit/5e48a2f439a0026ea6b0133852d774b3b42f097a))
* Update gitignore ([2b99bc4](https://github.com/Akurganow/use-persisted-state/commit/2b99bc42e0b2b511aa1a7277cb775fa4de2df631))

## [1.1.4](https://github.com/Akurganow/use-persisted-state/compare/v1.1.3...v1.1.4) (2023-10-08)

## [1.1.3](https://github.com/Akurganow/use-persisted-state/compare/v1.1.2...v1.1.3) (2023-10-08)


### Bug Fixes

* Github actions main job ([4dd9df1](https://github.com/Akurganow/use-persisted-state/commit/4dd9df14fa7db3fdba527faef2d1f61b83c98c99))
* Github actions main job ([839aea7](https://github.com/Akurganow/use-persisted-state/commit/839aea71db9b0423c2aadd301bfb09eaaa01c2aa))
* Github actions main job ([1b40f22](https://github.com/Akurganow/use-persisted-state/commit/1b40f221c6635fbb38c9d9ea4412c18be709b279))
* useStorageHandler missing useEffect deps ([3266ba3](https://github.com/Akurganow/use-persisted-state/commit/3266ba3a80f0ab6449ba9b8ad1ee404e64882b3c))

### [1.1.2](https://github.com/Akurganow/use-persisted-state/compare/v1.1.1...v1.1.2) (2021-02-09)


### Bug Fixes

* **toString:** IE11 fix (TypeError: Invalid calling object) ([1514cd6](https://github.com/Akurganow/use-persisted-state/commit/1514cd6e520a60163b5a834bf337dc679b12530c))

### [1.1.1](https://github.com/Akurganow/use-persisted-state/compare/v1.1.0...v1.1.1) (2020-12-18)

## [1.1.0](https://github.com/Akurganow/use-persisted-state/compare/v1.0.2...v1.1.0) (2020-10-04)


### Features

* Support SSR. Closes [#196](https://github.com/Akurganow/use-persisted-state/issues/196) ([9e17280](https://github.com/Akurganow/use-persisted-state/commit/9e1728038976686f679e4bf867c8150a66d14293))
* Watch key changes. Closes [#187](https://github.com/Akurganow/use-persisted-state/issues/187) ([f3699aa](https://github.com/Akurganow/use-persisted-state/commit/f3699aa46b24c9e55603b2f6c3f705eeb3c78d89))

### [1.0.2](https://github.com/Akurganow/use-persisted-state/compare/v1.0.1...v1.0.2) (2020-06-15)


### Bug Fixes

* **async storage:** setState in set hook ([e287091](https://github.com/Akurganow/use-persisted-state/commit/e287091669e2e40c4fa6d54328df285a920b249a))

### [1.0.1](https://github.com/Akurganow/use-persisted-state/compare/v1.0.0...v1.0.1) (2020-06-14)

## [1.0.0](https://github.com/Akurganow/use-persisted-state/compare/v0.2.5...v1.0.0) (2020-06-14)


### Features

* **examples:** add async storage example ([5377681](https://github.com/Akurganow/use-persisted-state/commit/5377681b5db547fb0add701f49f9ad426e6e36f7))
* **hook:** support async storage ([68195f7](https://github.com/Akurganow/use-persisted-state/commit/68195f7d75dbd58087dd8dc0b38d92c5bbb3837d))
* **storages:** add storages ([9a8640b](https://github.com/Akurganow/use-persisted-state/commit/9a8640b3dbbb50686ff7b286d35b9707af3428ce))

### [0.2.5](https://github.com/Akurganow/use-persisted-state/compare/v0.2.4...v0.2.5) (2020-06-02)


### Bug Fixes

* **clear:** dispatch event with old value ([38e05ef](https://github.com/Akurganow/use-persisted-state/commit/38e05ef77e88bc2de84b2352f63726b60096bad6))

### [0.2.4](https://github.com/Akurganow/use-persisted-state/compare/v0.2.3...v0.2.4) (2020-06-02)


### Bug Fixes

* **storage listener:** listen key remove ([76d4bf5](https://github.com/Akurganow/use-persisted-state/commit/76d4bf5227920e0739fc8292ffc7e657bb03f7c5))

### [0.2.3](https://github.com/Akurganow/use-persisted-state/compare/v0.2.2...v0.2.3) (2020-06-02)


### Bug Fixes

* **storage listener:** check values is not null ([109b7a1](https://github.com/Akurganow/use-persisted-state/commit/109b7a18f433f8b19f1c5e857c6c3021b26a0ad5))

### [0.2.2](https://github.com/Akurganow/use-persisted-state/compare/v0.2.1...v0.2.2) (2020-05-29)

### [0.2.1](https://github.com/Akurganow/use-persisted-state/compare/v0.2.0...v0.2.1) (2020-05-29)


### Bug Fixes

* **init:** don't call setState when init with initialValue ([cb17cfb](https://github.com/Akurganow/use-persisted-state/commit/cb17cfbcdf8731ff7695311b35771c2736a11580))

# [0.2.0](https://github.com/Akurganow/use-persisted-state/compare/v0.1.0...v0.2.0) (2020-05-29)

# [0.1.0](https://github.com/Akurganow/use-persisted-state/compare/v0.0.10...v0.1.0) (2019-09-24)

### Bug Fixes

* **actions:** comand name ([06160e7](https://github.com/Akurganow/use-persisted-state/commit/06160e7))
* **package:** email ([18c2bd3](https://github.com/Akurganow/use-persisted-state/commit/18c2bd3))
* **tests:** button text ([35bd20d](https://github.com/Akurganow/use-persisted-state/commit/35bd20d))
* **check value:** check key in ([9b3ab38](https://github.com/Akurganow/use-persisted-state/commit/9b3ab38))
* **empty key:** check that key in persisted storage ([aae8daa](https://github.com/Akurganow/use-persisted-state/commit/aae8daa))
* **initial value:** move initialPersist into hook ([98eced6](https://github.com/Akurganow/use-persisted-state/commit/98eced6))
* **eslint:** missed plugin ([ea67e59](https://github.com/Akurganow/use-persisted-state/commit/ea67e59))
* **clear:** dispatchEvent after clear ([4177143](https://github.com/Akurganow/use-persisted-state/commit/4177143))
* **example:** add clear ([4f382a0](https://github.com/Akurganow/use-persisted-state/commit/4f382a0))
* **examples:** remove unneded exports ([2dc5759](https://github.com/Akurganow/use-persisted-state/commit/2dc5759))
* **examples:** simplify ([97dca4f](https://github.com/Akurganow/use-persisted-state/commit/97dca4f))
* **examples:** typos ([4a10d2e](https://github.com/Akurganow/use-persisted-state/commit/4a10d2e))

### Features

* **lint:** init ([f54e050](https://github.com/Akurganow/use-persisted-state/commit/f54e050))
* **readme:** add codesandbox example ([d161824](https://github.com/Akurganow/use-persisted-state/commit/d161824))
* **tests:** add clear test ([e119c94](https://github.com/Akurganow/use-persisted-state/commit/e119c94))
