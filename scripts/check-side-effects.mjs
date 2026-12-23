// Only a storage adapter may act at import (docs/packaging.md), so `sideEffects` must name exactly the published
// adapter files. Bundlers drop every other file whose exports a consumer leaves unused. A missing entry passes every
// other check, and only drops the effect of an import made for that effect alone.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ADAPTER_FILE = /^(lib\/storages|esm\/storages|storages)\/[^/]+\.[cm]?js$/

// The dry run lists the files the tarball would hold, so a stale file in `lib/` counts as it would when published.
// The command string holds no input, so the shell cannot inject anything. The shell finds npm.cmd on Windows.
const pack = spawnSync('npm pack --dry-run --json --ignore-scripts', {
  cwd: packageRoot,
  encoding: 'utf8',
  shell: true,
})

if (pack.status !== 0) {
  console.error(
    `npm pack --dry-run failed, so the published files are unknown. Fix the error below and run again:\n${pack.stderr}`,
  )
  process.exit(1)
}

const adapterFiles = JSON.parse(pack.stdout)[0]
  .files.map(file => file.path)
  .filter(path => ADAPTER_FILE.test(path))
  .sort()
const { sideEffects } = JSON.parse(readFileSync(resolve(packageRoot, 'package.json'), 'utf8'))

if (!Array.isArray(sideEffects)) {
  console.error(
    `package.json "sideEffects" must list the adapter files, and its value is ${JSON.stringify(sideEffects)}. ` +
      'Set it to an array of the adapter file paths, as docs/packaging.md describes.',
  )
  process.exit(1)
}

// Entries are exact paths, so a glob or a value that is not a string matches no adapter file.
const toPath = entry => (typeof entry === 'string' ? entry.replace(/^\.\//, '') : entry)
const listed = sideEffects.map(toPath)
const missing = adapterFiles.filter(path => !listed.includes(path))
const unmatched = sideEffects.filter(entry => !adapterFiles.includes(toPath(entry)))

if (missing.length > 0 || unmatched.length > 0) {
  console.error('package.json "sideEffects" must name exactly the published storage adapter files.')
  if (missing.length > 0) console.error(`Missing from the list: ${missing.join(', ')}`)
  if (unmatched.length > 0) {
    console.error(`Entries that match no adapter file: ${unmatched.map(entry => JSON.stringify(entry)).join(', ')}`)
  }
  console.error('Add each adapter file as "./<path>", and remove the other entries. See docs/packaging.md.')
  process.exit(1)
}

console.log(`sideEffects names the ${adapterFiles.length} published adapter files`)
