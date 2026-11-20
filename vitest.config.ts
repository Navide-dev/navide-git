import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

// Self-contained: the public @navide packages resolve from node_modules (the
// tarballs a Navide GitHub Release carries), not from a Navide checkout.
const excluded = ['**/node_modules/**', '**/dist/**']
const setupFiles = ['src/gitMessages.ts']
const heavy = ['tests/compositionBoundary.test.ts']
// Catalog checks read plugin-ui's own strings, which src/gitMessages.ts would
// already have merged this plugin's strings into: they run without it.
const i18n = ['tests/i18n/**/*.test.ts']

export default defineConfig({
  plugins: [vue()],
  test: {
    environment: 'node',
    globals: false,
    // Transform the public packages like source, as the Navide repository's
    // aliases did: vi.resetModules() then re-evaluates their module state
    // (settings store, migration flag) instead of keeping Node's cached copy.
    server: { deps: { inline: [/@navide\//] } },
    projects: [
      { extends: true, test: {
        name: 'navide-git', include: ['src/**/*.{test,spec}.ts'], exclude: excluded, setupFiles,
      } },
      { extends: true, test: {
        name: 'navide-git-artifacts', include: ['tests/**/*.{test,spec}.ts'], exclude: [...excluded, ...heavy, ...i18n], setupFiles,
      } },
      { extends: true, test: { name: 'navide-git-i18n', include: i18n, exclude: excluded } },
      // Packs and builds an external consumer; runs on its own fork.
      { extends: true, test: {
        name: 'navide-git-artifacts-heavy', include: heavy, exclude: excluded, setupFiles,
        globalSetup: ['tests/support/packedPackages.ts'],
        poolOptions: { forks: { singleFork: true } },
      } },
    ],
  },
})
