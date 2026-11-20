import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { TestProject } from 'vitest/node'

// Vitest globalSetup for the composition test: packs this plugin once and
// hands the test the tarballs an external consumer installs — the plugin's
// own and the public @navide packages under vendor/.

declare module 'vitest' {
  export interface ProvidedContext {
    publicPackageTarballs: Record<string, string>
  }
}

const packageRoot = resolve(import.meta.dirname, '../..')
const vendored: Record<string, RegExp> = {
  '@navide/plugin-contracts': /^navide-plugin-contracts-\d+\.\d+\.\d+\.tgz$/,
  '@navide/plugin-sdk': /^navide-plugin-sdk-\d+\.\d+\.\d+\.tgz$/,
  '@navide/plugin-ui': /^navide-plugin-ui-\d+\.\d+\.\d+\.tgz$/,
}

export default function setup(project: TestProject): () => void {
  const packDirectory = mkdtempSync(join(tmpdir(), 'navide-git-pack-'))
  const vendorFiles = readdirSync(join(packageRoot, 'vendor'))
  const tarballs: Record<string, string> = {}
  for (const [name, pattern] of Object.entries(vendored)) {
    const matches = vendorFiles.filter((file) => pattern.test(file))
    if (matches.length !== 1) throw new Error(`expected one ${name} tarball in vendor/, found ${matches.length}`)
    tarballs[name] = join(packageRoot, 'vendor', matches[0])
  }
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const packed = execFileSync(npm, ['pack', '--pack-destination', packDirectory, '--silent'], {
    cwd: packageRoot, encoding: 'utf8', shell: process.platform === 'win32',
  }).trim().split('\n').pop()!
  tarballs['@navide/navide-git'] = join(packDirectory, packed)
  project.provide('publicPackageTarballs', tarballs)
  return () => rmSync(packDirectory, { recursive: true, force: true })
}
