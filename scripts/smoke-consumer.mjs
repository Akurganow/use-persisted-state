// Check the maintained public and compatibility path matrix against the packed package.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInThisContext } from 'node:vm'

const packageName = '@plq/use-persisted-state'
const requireCjs = createRequire(import.meta.url)

// One list, so adding a backend does not mean remembering every loop below.
// `areas` names the exports an extension backend splits into; a web storage
// backend has none and ships a single default.
const adapters = [
  { name: 'local-storage', areas: [] },
  { name: 'session-storage', areas: [] },
  { name: 'browser-storage', areas: ['local', 'sync', 'managed'] },
  { name: 'chrome-storage', areas: ['local', 'sync', 'managed'] },
]

function createMemoryWebStorage() {
  const items = new Map()

  return {
    getItem: key => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => {
      items.set(key, String(value))
    },
    removeItem: key => {
      items.delete(key)
    },
  }
}

function createExtensionStorageStub() {
  return {
    onChanged: { addListener() {} },
    local: {},
    sync: {},
    managed: {},
  }
}

// defineProperty rather than assignment: Node may ship these as accessors on
// globalThis, and a failed strict-mode assignment would throw before any check.
function defineGlobal(name, value) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
}

// Import-time browser stubs keep this check focused on package resolution and module identity. The web storage
// adapters use a storage area only where `window` exists. The cross-style check below writes through one, so
// `window` stands in for the browser's global object.
defineGlobal('window', globalThis)
defineGlobal('addEventListener', () => {})
defineGlobal('removeEventListener', () => {})
defineGlobal('localStorage', createMemoryWebStorage())
defineGlobal('sessionStorage', createMemoryWebStorage())
defineGlobal('chrome', { storage: createExtensionStorageStub() })
defineGlobal('browser', { storage: createExtensionStorageStub() })

const results = []

async function check(label, action) {
  try {
    await action()
    results.push({ label })
  } catch (error) {
    results.push({ label, error })
  }
}

async function assertNoDrift(specifier) {
  const cjsExports = requireCjs(specifier)
  const namespace = await import(specifier)
  // A transpiler interop marker on the CJS side, not public API.
  const cjsKeys = Object.keys(cjsExports).filter(key => key !== '__esModule')

  // Compared as sets rather than walked from the CJS side, so an export the
  // hand-written wrapper grew and the build output never had is caught too.
  assert.deepEqual(
    Object.keys(namespace).sort(),
    cjsKeys.sort(),
    `require and import of ${specifier} expose different export names`,
  )

  for (const key of cjsKeys) {
    assert(Object.is(namespace[key], cjsExports[key]), `"${key}" differs between require and import of ${specifier}`)
  }
}

async function assertLegacyIdentity(specifier) {
  const cjsExports = requireCjs(specifier)
  const namespace = await import(specifier)

  assert(Object.is(namespace.default, cjsExports), `import of ${specifier} does not expose the require instance`)
}

const specifiers = [
  packageName,
  ...adapters.map(({ name }) => `${packageName}/storages/${name}`),
  `${packageName}/lib`,
  `${packageName}/lib/index.js`,
  ...adapters.flatMap(({ name }) => [`${packageName}/lib/storages/${name}`, `${packageName}/lib/storages/${name}.js`]),
  `${packageName}/lib/@types/storage`,
]

for (const specifier of specifiers) {
  await check(`require ${specifier}`, () => {
    requireCjs(specifier)
  })
  await check(`import ${specifier}`, () => import(specifier))
}

// Modern resolvers bypass node10 stubs, so verify them by file path.
// Resolve inside named checks so a broken map reports the affected case.
function resolvePackageRoot() {
  return dirname(requireCjs.resolve(`${packageName}/package.json`))
}

for (const { name } of adapters) {
  await check(`node10 stub: storages/${name}`, () => {
    const stub = requireCjs(join(resolvePackageRoot(), 'storages', `${name}.js`))
    const viaLib = requireCjs(`${packageName}/lib/storages/${name}.js`)

    assert.deepEqual(Object.keys(stub), Object.keys(viaLib), 'stub exposes a different shape than lib')

    for (const key of Object.keys(viaLib)) {
      assert(Object.is(stub[key], viaLib[key]), `"${key}" is a second instance in the stub`)
    }
  })
}

// Preserve pre-map source paths as resolution-only compatibility.
for (const subpath of ['src/index.ts', 'src/@types/storage.ts']) {
  await check(`compat: ${subpath} still resolves`, () => {
    requireCjs.resolve(`${packageName}/${subpath}`)
  })
}

await check(`require ${packageName}/package.json`, () => {
  assert.equal(requireCjs(`${packageName}/package.json`).name, packageName)
})
await check(`import ${packageName}/package.json`, async () => {
  const namespace = await import(`${packageName}/package.json`, { with: { type: 'json' } })

  assert.equal(namespace.default.name, packageName)
})

await check('identity: root default', async () => {
  const cjsDefault = requireCjs(packageName).default
  const esmDefault = (await import(packageName)).default

  assert.equal(typeof cjsDefault, 'function', 'require default is not a function')
  assert(Object.is(esmDefault, cjsDefault), 'root default differs between require and import')
})

for (const { name } of adapters.filter(adapter => adapter.areas.length === 0)) {
  await check(`identity: storages/${name} default`, async () => {
    const specifier = `${packageName}/storages/${name}`

    assert(Object.is((await import(specifier)).default, requireCjs(specifier).default))
  })
}

for (const { name, areas } of adapters.filter(adapter => adapter.areas.length > 0)) {
  await check(`identity: storages/${name} areas`, async () => {
    const specifier = `${packageName}/storages/${name}`
    const namespace = await import(specifier)
    const cjsExports = requireCjs(specifier)

    for (const area of areas) {
      assert(Object.is(namespace[area], cjsExports[area]), `"${area}" differs between require and import`)
    }
  })
}

await check('identity: new alias resolves to the legacy lib instance', async () => {
  const viaAlias = (await import(`${packageName}/storages/local-storage`)).default
  const viaLegacyPath = requireCjs(`${packageName}/lib/storages/local-storage`).default

  assert(Object.is(viaAlias, viaLegacyPath))
})

await check('identity: legacy ./lib', () => assertLegacyIdentity(`${packageName}/lib`))
await check('identity: legacy ./lib/storages/local-storage.js', () =>
  assertLegacyIdentity(`${packageName}/lib/storages/local-storage.js`),
)

await check('drift: root', () => assertNoDrift(packageName))

for (const { name } of adapters) {
  await check(`drift: storages/${name}`, () => assertNoDrift(`${packageName}/storages/${name}`))
}

// Node hands a default import of CommonJS the whole `module.exports`; toolchains
// following the `__esModule` convention hand it `exports.default` instead —
// webpack when a rule types `.mjs` as `javascript/auto` (Storybook's builder
// does), Babel, and TypeScript's `esModuleInterop` emit. Node alone cannot
// exercise that convention, so each wrapper the `import` condition resolves to
// is compiled by TypeScript and must still expose exactly what `require` does.
function loadWrapperUnderEsModuleConvention(specifier) {
  const wrapperPath = fileURLToPath(import.meta.resolve(specifier))
  const outputText = compileToCommonJs(wrapperPath)
  const module = { exports: {} }

  // The emitted code keeps the wrapper's relative specifiers, which resolve beside the original wrapper.
  runInThisContext(`(function (exports, require, module) {${outputText}\n})`, { filename: wrapperPath })(
    module.exports,
    createRequire(wrapperPath),
    module,
  )

  return module.exports
}

// TypeScript 7 ships no `transpileModule`, so this runs `tsc` on a copy of the wrapper
// and returns the CommonJS it emits.
function compileToCommonJs(wrapperPath) {
  // Inside the consumer directory, so the cleanup in smoke.mjs removes it.
  const compileDir = mkdtempSync(join(dirname(fileURLToPath(import.meta.url)), 'wrapper-'))
  // The copy keeps the wrapper's base name, so a tsc error shows which wrapper failed. `.js`, not `.mjs`:
  // TypeScript keeps ESM syntax for a `.mjs` name whatever the module setting.
  const fileName = `${basename(wrapperPath, '.mjs')}.js`
  const input = join(compileDir, fileName)
  const outDir = join(compileDir, 'out')
  // The copy sits alone, so tsc compiles the wrapper and none of the files it imports.
  copyFileSync(wrapperPath, input)
  // `--ignoreConfig` avoids TS5112: tsc refuses named files when a tsconfig.json
  // sits in the working directory or above it.
  const tscArgs = [
    '--module',
    'commonjs',
    '--esModuleInterop',
    '--allowJs',
    '--ignoreConfig',
    '--outDir',
    outDir,
    input,
  ]

  // `node` runs the script because Windows cannot execute a shebang file directly.
  execFileSync(process.execPath, [process.env.SMOKE_TSC, ...tscArgs], { stdio: 'inherit' })

  return readFileSync(join(outDir, fileName), 'utf8')
}

for (const specifier of [packageName, ...adapters.map(({ name }) => `${packageName}/storages/${name}`)]) {
  await check(`interop: ${specifier} under the __esModule convention`, () => {
    const cjsExports = requireCjs(specifier)
    const wrapperExports = loadWrapperUnderEsModuleConvention(specifier)
    // Interop markers, the transpiled wrapper's own included, are not public API.
    const keysOf = exports => Object.keys(exports).filter(key => key !== '__esModule')

    assert.deepEqual(keysOf(wrapperExports).sort(), keysOf(cjsExports).sort(), 'wrapper exposes different export names')

    for (const key of keysOf(cjsExports)) {
      assert(Object.is(wrapperExports[key], cjsExports[key]), `"${key}" differs from require`)
    }
  })
}

await check('cross-style: listener added via import fires on write via require', async () => {
  const esmAdapter = (await import(`${packageName}/storages/local-storage`)).default
  const cjsAdapter = requireCjs(`${packageName}/storages/local-storage`).default
  const received = []
  const listener = changes => {
    received.push(changes)
  }

  esmAdapter.onChanged.addListener(listener)
  try {
    cjsAdapter.set({ 'smoke-key': 'smoke-value' })
  } finally {
    esmAdapter.onChanged.removeListener(listener)
  }

  assert.equal(received.length, 1, 'listener did not fire exactly once')
  assert.equal(received[0]['smoke-key'].newValue, 'smoke-value')
})

const failures = results.filter(result => result.error)

for (const result of results) {
  console.log(`${result.error ? 'FAIL' : '  ok'}  ${result.label}`)
}

if (failures.length > 0) {
  console.error(`\n${failures.length} of ${results.length} smoke checks failed`)
  for (const failure of failures) {
    console.error(`\n${failure.label}\n  ${failure.error.message}`)
  }
  process.exit(1)
}

console.log(`\nAll ${results.length} smoke checks passed`)
