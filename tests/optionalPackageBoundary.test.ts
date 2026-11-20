import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// The Host half of this boundary (no private feature packages, the Git
// package kept out of the Host build graph, the Host recovery inventory
// matching the bridge contract, the factory artifacts) is checked in the
// Navide repository.
const packageRoot = resolve(import.meta.dirname, '..')

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
}

function sourceText(root: string): string {
  return readdirSync(root, { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(root, entry.name)
      if (entry.isDirectory()) return sourceText(path)
      return /\.(?:ts|vue)$/.test(entry.name) ? readFileSync(path, 'utf8') : ''
    })
    .join('\n')
}

describe('navide.git public package boundary', () => {
  it('builds navide.git only from public plugin packages', () => {
    const manifest = readJson(join(packageRoot, 'package.json'))
    const ranges = (manifest.dependencies ?? {}) as Record<string, string>
    const dependencies = Object.keys(ranges)

    // plugin-sdk and plugin-contracts are plugin-ui's peers, declared so a
    // checkout of this repository installs them too.
    expect(dependencies.sort()).toEqual([
      '@navide/plugin-contracts',
      '@navide/plugin-sdk',
      '@navide/plugin-ui',
      'vue',
      'vue-i18n',
    ])
    // A 1.x range, or a 1.x tarball of the public package (a local file or a
    // Navide GitHub Release).
    for (const name of ['@navide/plugin-contracts', '@navide/plugin-sdk', '@navide/plugin-ui']) {
      const tarball = new RegExp(`/${name.replace('@navide/', 'navide-')}-1\\.\\d+\\.\\d+\\.tgz$`)
      expect(/^\^1\./.test(ranges[name]) || tarball.test(ranges[name]), `${name}: ${ranges[name]}`).toBe(true)
    }
  })

  it('does not import Host implementation aliases', () => {
    const source = sourceText(join(packageRoot, 'src'))
    for (const privateAlias of ['@navide/git-feature', '@navide/terminal', '@navide/plugin-shell']) {
      expect(source.includes(privateAlias), privateAlias).toBe(false)
    }
  })
})
