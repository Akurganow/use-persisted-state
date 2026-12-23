// Exercise the packed tarball in a throwaway consumer, not the worktree.
// Script-owned paths keep the Windows-compatible shell commands safe.
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

if (!existsSync(join(packageRoot, 'lib', 'index.js'))) {
  console.error('lib/ is missing, run `npm run build` before the smoke check')
  process.exit(1)
}

const workDir = mkdtempSync(join(tmpdir(), 'use-persisted-state-smoke-'))

try {
  const packReport = JSON.parse(
    execSync(`npm pack --json --pack-destination "${workDir}"`, { cwd: packageRoot, encoding: 'utf8' }),
  )
  const tarball = join(workDir, packReport[0].filename)

  const consumerDir = join(workDir, 'consumer')
  mkdirSync(consumerDir)
  // The committed lockfile pins @plq/is and the React peers that the tarball needs.
  for (const file of ['package.json', 'package-lock.json']) {
    cpSync(join(packageRoot, 'scripts', 'smoke-consumer', file), join(consumerDir, file))
  }
  execSync('npm ci --no-audit --no-fund --ignore-scripts', { cwd: consumerDir, stdio: 'inherit' })
  execSync(`npm install --no-save --no-audit --no-fund --ignore-scripts "${tarball}"`, {
    cwd: consumerDir,
    stdio: 'inherit',
  })

  // npm may resolve packages the lockfile does not pin when it installs the tarball, because it
  // reads registry metadata for the tarball's dependency and peers. The assertion below fails if it
  // did. With --no-save, npm records the installed packages in the hidden lockfile under
  // node_modules, not in the consumer's package-lock.json.
  const listPackages = lockfile =>
    Object.entries(JSON.parse(readFileSync(join(consumerDir, lockfile), 'utf8')).packages)
      .filter(([path]) => path !== '')
      .map(([path, { version }]) => `${path}@${version}`)
      .sort()
  const tarballPackage = `node_modules/${packReport[0].name}@${packReport[0].version}`
  assert.deepEqual(
    listPackages('node_modules/.package-lock.json'),
    [...listPackages('package-lock.json'), tarballPackage].sort(),
    'The tarball install changed the packages pinned by scripts/smoke-consumer/package-lock.json. Either a range of this package no longer admits a pinned version, or the lockfile lacks a package the tarball needs. Set the pins in scripts/smoke-consumer/package.json to versions the ranges admit. Then run `npm install --package-lock-only` in that directory and commit both files.',
  )

  cpSync(join(packageRoot, 'scripts', 'smoke-consumer.mjs'), join(consumerDir, 'smoke-consumer.mjs'))
  // TypeScript reads `.mts` as an ES module and `.cts` as CommonJS, so one source is checked as both.
  for (const extension of ['mts', 'cts']) {
    cpSync(join(packageRoot, 'scripts', 'smoke-consumer', 'usage.ts'), join(consumerDir, `usage.${extension}`))
  }
  // The consumer has no TypeScript, so the interop and types checks borrow this repository's `tsc`.
  // The `exports` of `typescript` hide `bin/tsc`, so the path comes from `bin` in its manifest.
  const requireFromPackage = createRequire(join(packageRoot, 'package.json'))
  const typescriptManifest = requireFromPackage.resolve('typescript/package.json')
  const tscPath = resolve(dirname(typescriptManifest), requireFromPackage(typescriptManifest).bin.tsc)
  execSync('node smoke-consumer.mjs', {
    cwd: consumerDir,
    stdio: 'inherit',
    env: { ...process.env, SMOKE_TSC: tscPath },
  })
} catch (error) {
  console.error(`Smoke check failed, work directory kept for inspection: ${workDir}`)
  throw error
}

rmSync(workDir, { recursive: true, force: true })
