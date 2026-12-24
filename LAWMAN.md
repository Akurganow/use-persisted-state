---
contract_version: 4
---

# Constitution of Akurganow/use-persisted-state

## Read first

- README.md
- CONTRIBUTING.md
- .agents/rules/project-overview.md
- docs/packaging.md

## Departments

- abstractions: judged by .agents/rules/code-design-best-practices.md
- proportion: judged by .agents/rules/code-quality.md
- logic: judged by docs/storage-api.md
- tests: judged by .agents/rules/testing.md
- security: judged by SECURITY.md
- privacy: judged by PRIVACY.md
- agent-config: judged by .agents/rules/agent-configuration.md
- claims: judged by docs/claims.md
- dependencies: judged by .agents/rules/project-overview.md
- text-residue: judged by .agents/rules/javascript-typescript-guidelines.md

## Fence

- Lint (`npm run lint`, Biome) and the duplicate check (`npm run lint:duplicates`, jscpd) run on every push and pull request to main, dev and next, on Linux, macOS and Windows: .github/workflows/main.yml
- The type check of the tests (`npm run typecheck`), the Vitest tests (`npm run test`) and the same tests in random order (`npm run test:random`) run after lint on the same three systems: .github/workflows/main.yml
- The build (`npm run build`, `tsc`) and the package check (`npm run check:package`: packed-tarball smoke matrix, wrapper declarations, publint, attw) run after the tests on the same three systems: .github/workflows/main.yml
- The tests, the build and the package check also run on Node 26, on Linux only: .github/workflows/main.yml
- The end-to-end tests (`npm run test:e2e`, Playwright) run the built package in Chromium, Firefox and WebKit after lint, on Linux only. A Chromium extension page covers the `chrome.storage` adapter: .github/workflows/main.yml
- The fence does not run an extension page in Firefox, and it does not run any browser on macOS or Windows. The `browser.storage` adapter has no end-to-end test.
- The fence exercises only the React version in package-lock.json. A regression on any other React in the peer range passes it.
- The fence does not compare the package check of the base revision with the changed one. A compatibility break of a path that scripts/smoke-consumer.mjs does not name passes it.
- The fence does not run the release. A break in .release-it.js, scripts/publish-release.mjs or the retry shows only when the Release workflow runs: .github/workflows/release.yml

## Regression proof

- npm run lint
- npm run lint:duplicates
- npm run typecheck
- npm run test
- npm run test:random
- npm run build
- npm run check:package

## Not judged

- package-lock.json
- CHANGELOG.md

## Execution

- Run code only in a copy under the run directory. Never run it in the clone.
- The tree expects the Node version named in .node-version.
- The tree expects npm, as package-lock.json shows. Install with `npm ci --ignore-scripts`, as the workflow does.
- `npm run check:package` needs `npm run build` first. It packs a tarball, installs it into a throwaway consumer and runs publint and attw from `devDependencies`.
- Never run `release-it` or `scripts/publish-release.mjs`. They tag, push and publish to npm. Releases run only in the Release workflow.

## Executor loads

- .agents/rules/code-design-best-practices.md
- .agents/rules/code-quality.md
- .agents/rules/javascript-typescript-guidelines.md
- .agents/rules/testing.md

## Labels

- `needs-human` (owner attention): Lawman cannot decide this issue alone. A person decides on it.
- `bug`: Something isn't working
- `enhancement`: New feature or request
- `documentation`: Improvements or additions to documentation
- `dependencies`: Pull requests that update a dependency file

## Licenses

reaches copies
use non-commercial
sources none
