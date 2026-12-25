---
description: Testing rules - where a test goes, prove a test can fail, never enshrine a bug as the contract
trigger: always
tags:
  - testing
  - vitest
  - quality
---

## Testing

Vitest and React Testing Library, plus Playwright for the end-to-end kind. In the jsdom kinds, web storage is
jsdom's own `localStorage` and `sessionStorage`. In the unit kind, extension storage is the fake in
`__tests__/helpers/webextension-storage-fake.ts`.

### Where a test goes

Each kind has its own directory and environment. The first three are Vitest projects in `vitest.config.mts`:

| Directory | Kind | Environment | Script |
| --- | --- | --- | --- |
| `__tests__/unit/` | No React rendering; fakes allowed | jsdom | `npm run test:unit` |
| `__tests__/integration/` | A hook rendered by React Testing Library with a storage adapter or fake | jsdom | `npm run test:integration` |
| `__tests__/functional/` | The package in a runtime without a DOM, such as a server render or an import | Node | `npm run test:functional` |
| `__tests__/e2e/` | The built package, for what needs a real browser | Chromium, Firefox and WebKit (Playwright) | `npm run test:e2e` |

A test goes by its kind.

What both hooks promise is tested once, in `integration/both-hooks.test.tsx`, which runs each test on the
four storages in `STORAGES`. The two other files there each hold what one hook promises alone.
`use-persisted-state.test.tsx` also holds the hook tests with the bundled `localStorage` adapter.

A fixture shared by tests in more than one file lives in `__tests__/helpers/`, which holds no tests.
`__tests__/types/` holds type checks that `npm run typecheck` compiles and no runner executes.
`npm test` runs the three Vitest kinds. The e2e kind is not a Vitest project: it runs under Playwright, which
builds the package and the app in `__tests__/e2e/app/`, then serves them. A test file outside the
four kind directories does not run.

### End-to-end tests

The app in `__tests__/e2e/app/` is the e2e kind's own fixture, not a helper.

- An e2e test covers only what needs a real browser: a storage event between tabs, per-tab `sessionStorage`, a full or denied `localStorage`, and extension storage.
- The app serves `/?storage=local`, `/?storage=session` and `extension/page.html`.
- Each run builds the package and the app, then serves them on port 4173, so run one at a time per machine.
- Test files end in `.test.ts`. The extension project runs no other name. Web tests live in `__tests__/e2e/`, outside `extension/`. Extension tests live in `__tests__/e2e/extension/` and run on Chromium only, because Playwright loads extensions only there ([Playwright docs](https://playwright.dev/docs/chrome-extensions)).
- Tests find the counter's `<output>` by its role, `status`.
- Run one browser with `npm run test:e2e -- --project=webkit`. Run both Chromium projects with `--project="chromium*"`. Run one test with `-g "<title>"`. `--headed` shows the browser, and `--debug` steps through a test.

### Prove sensitivity

Every new or changed test must have concrete evidence that it fails when its protected behaviour is
broken. Record one of these against the real target branch, environment, and build:

- **RED before GREEN:** run the test on the actual faulty state and capture the expected failure.
- **Mutation:** introduce the specific fault the test should catch and capture the failure.

Name the defect or mutation each regression test detects. A green run on corrected code alone is not
evidence. A different auditor must verify the sensitivity; the test author cannot approve their own
test. If no tests change during a behaviour-preserving refactor, compare the existing suite before
and after instead of inventing test churn.

### Never enshrine a bug as the contract

Assert the intended public contract, not merely the current implementation. When behaviour is wrong,
fix both the behaviour and any test that enshrines it.

### Test the real target

A suite run against the wrong branch, environment, or build proves nothing. In particular, jsdom has
`window`, so SSR and import checks belong in `__tests__/functional/`, which runs in Node.

### Practice

- Drive hooks with `renderHook`; wrap state updates and async work in `act`.
- Assert observable behaviour, not internal state.
- Clean up between cases. Some adapters keep module-level registries, so state leaks across tests and
  one case can silently pass because another ran first.
- Cover both the sync and the async storage paths — they are separate implementations with separate
  failure modes.
- Every unit and integration test starts with empty `localStorage` and `sessionStorage`, because
  `__tests__/helpers/reset-storage.ts` clears them before each test. The extension storage fake stores nothing.
- Verify that listeners are removed and effects cleaned up. Leaked subscriptions are a real failure
  mode for this library, not a hypothetical one.
