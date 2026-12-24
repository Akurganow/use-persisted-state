# Migrating to version 4

Your stored values carry over from every earlier version. Do the steps for the version you come from. A
TypeScript build finds most of the places to change.

## From version 3

1. **Replace `createPersistedState` and `createAsyncPersistedState`.** They are gone, and so are the default
   export and the type `PersistedState`. See [from a factory to a definition](#from-a-factory-to-a-definition).
2. **Add the third element to your own types for the result of `useAsyncPersistedState`.** The hook now returns
   `[value, setValue, { isLoading }]`. Destructuring two elements still works.
3. **Change imports of internal files.** Only the package root, `storages/<adapter>` and
   `lib/storages/<adapter>` can be imported. Import types such as `Storage` from the root, not from
   `lib/@types/storage`.
4. **Look for setters inside `startTransition`.** A set now shows at once, so the previous screen no longer
   stays while the next one loads. To keep the previous screen, hold the value in `useState` and set it
   inside the transition. Call the persisted setter in the same handler.
5. **Check your own storage.** It has to store a change before it calls the `onChanged` listeners, because the
   hooks then call `get`. Declare the `get` of an asynchronous storage with `async`, because
   `definePersistedState` then knows that the storage is asynchronous. See the [storage
   API](storage-api.md#onchanged).

You can then remove code that version 3 needed:

- a wrapper that shows a component only after hydration, such as `dynamic(…, { ssr: false })`. Keep it if the
  component or its `initialValue` function cannot run on a server. See [rendering on a
  server](hooks.md#rendering-on-a-server);
- your own flag that says whether an asynchronous value has loaded.

### What behaves differently

- **After a clear or a removal, a hook shows the first initial value it got for its key.** Version 3 showed
  the one from the latest render.
- **A value stays the object you set.** A `Date` becomes a string, and `NaN` becomes `null`, only after a
  reload. Version 3 showed a copy read back from storage. When you set `undefined`, every hook of the key now
  shows it.
- **A set that fails shows what storage holds.** Version 3 went back to the value from before the set.
- **An updater always starts from what storage holds**, also after a change that nobody reported.
- **When the stored data is not valid, or holds nothing for the key, every hook shows the initial value.**
  Version 3 kept the value of a mounted hook.
- **Where the browser denies `localStorage`, values stay until the page reloads.** Version 3 discarded every
  write there.
- **Without a browser, as in a terminal app, each set on `local-storage` starts from nothing**, so it resets the
  other keys. Version 3 kept the values on the screen. Pass [your own storage](storage-api.md) there.
- **A component that sets its own value while it renders** can make React commit the old value first.
- **An error thrown by an `initialValue` function** no longer reaches the caller of `clearPersistedState`,
  because a clear does not call that function.

One more difference concerns your own listeners on `local-storage` or `session-storage`. A key can be written
again before the event of its removal arrives. The listeners then get one report with the current value.
Version 3 reported the removal first.

## From version 2

Do these steps first, then the ones for version 3.

1. **Upgrade React to 19 or later, and Node to 24 or later.** On React 16.8 to 18, stay on version 2.
2. **List `react-dom` in your own `package.json`** if your app uses it. The package no longer asks for it.
3. **Use a bundler and a test runner that read `exports`** in `package.json`. Webpack 4 and Browserify do not.
4. **Handle failed sets.** A set that fails no longer leaves its value on the screen. Catch the error, and
   keep the user's input in your own state.
5. **Make updaters pure.** An asynchronous hook can call an updater more than once.
6. **Rename the type `UsePersistedState`** to `UseAsyncPersistedState` where it types an asynchronous hook.

Also new since version 2:

- An updater given to an asynchronous hook before the load waits for the stored value. In version 2 it
  started from the initial value and overwrote the stored one.
- Without a `window`, the web storage adapters read nothing and discard every write. Run tests that need
  them in a DOM environment such as jsdom.
- The web storage adapters report what the storage holds, not what a `storage` event says. A test that
  dispatches such an event has to change the storage first and pass `storageArea`.

## From a factory to a definition

A factory call becomes two things: a definition, created once outside your components, and a hook that takes
it.

Before:

```jsx
import createPersistedState from '@plq/use-persisted-state'
import storage from '@plq/use-persisted-state/storages/local-storage'

const [usePersistedState, clear] = createPersistedState('example', storage)

function Counter() {
  const [count, setCount] = usePersistedState('count', 0)
  // …
}
```

After:

```jsx
import { clearPersistedState, definePersistedState, usePersistedState } from '@plq/use-persisted-state'
import storage from '@plq/use-persisted-state/storages/local-storage'

const example = definePersistedState('example', storage)

function Counter() {
  const [count, setCount] = usePersistedState(example, 'count', 0)
  // …
}
```

| Before | After |
| --- | --- |
| `createPersistedState(name, storage)`, `createAsyncPersistedState(name, storage)` | `definePersistedState(name, storage)` |
| the returned hook, synchronous storage | `usePersistedState(definition, key, initialValue)` |
| the returned hook, asynchronous storage | `useAsyncPersistedState(definition, key, initialValue)` |
| the returned `clear()` | `clearPersistedState(definition)` |

Keep the name. The new code then reads what the old code wrote.
