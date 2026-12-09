// Exercise the packed tarball in a throwaway consumer, not the worktree.
// Script-owned paths keep the Windows-compatible shell commands safe.
import { execSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
  writeFileSync(
    join(consumerDir, 'package.json'),
    `${JSON.stringify({ name: 'smoke-consumer', private: true }, null, 2)}\n`,
  )
  execSync(`npm install --no-audit --no-fund --ignore-scripts "${tarball}"`, { cwd: consumerDir, stdio: 'inherit' })

  cpSync(join(packageRoot, 'scripts', 'smoke-consumer.mjs'), join(consumerDir, 'smoke-consumer.mjs'))
  // The consumer installs only the tarball, so the interop check borrows this repository's `tsc`.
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
