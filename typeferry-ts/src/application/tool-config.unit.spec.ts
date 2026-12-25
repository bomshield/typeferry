import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { BrowserCiCompletionReporter } from './browser-ci-reporter'
import { defineConfig, resolveApplicationConfig } from './config'
import { createServerBuildOptions } from './server-build'
import { createTestConfig } from './test-config'
import { createViteConfig } from './vite-config'

const ROOT = '/workspace/application'

describe('application tool configuration', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  const config = resolveApplicationConfig(ROOT)

  it('creates the conventional Vite configuration and resolves targetAliases', () => {
    const viteConfig = createViteConfig(config, 'build')

    expect(viteConfig.configFile).toBe(false)
    expect(viteConfig.root).toBe(`${ROOT}/client`)
    expect(viteConfig.build).toMatchObject({
      outDir: '../dist/client',
      manifest: true,
      target: 'es2023',
    })

    const aliased = resolveApplicationConfig(ROOT, {
      client: {
        targetAliases: [
          {
            find: /^@\/client\/pages\/media$/,
            web: 'client/pages/media.tsx',
            ios: 'client/pages/media.native.tsx',
          },
        ],
      },
    })

    const webVite = createViteConfig(aliased, 'build', 'web')
    expect(webVite.resolve?.alias).toEqual([
      {
        find: /^@\/client\/pages\/media$/,
        replacement: `${ROOT}/client/pages/media.tsx`,
      },
      { find: 'react', replacement: `${ROOT}/node_modules/react` },
      { find: 'react-dom', replacement: `${ROOT}/node_modules/react-dom` },
      { find: '@', replacement: ROOT },
    ])

    const iosAliased = resolveApplicationConfig(ROOT, {
      application: { id: 'com.example.app', name: 'App' },
      client: {
        targets: {
          ios: { runtime: 'capacitor', backend: { origin: 'https://example.invalid' } },
        },
        targetAliases: aliased.client.targetAliases,
      },
    })
    const iosVite = createViteConfig(iosAliased, 'build', 'ios')
    expect(iosVite.resolve?.alias).toEqual([
      {
        find: /^@\/client\/pages\/media$/,
        replacement: `${ROOT}/client/pages/media.native.tsx`,
      },
      { find: 'react', replacement: `${ROOT}/node_modules/react` },
      { find: 'react-dom', replacement: `${ROOT}/node_modules/react-dom` },
      { find: '@', replacement: ROOT },
    ])
  })

  it('creates the conventional bundled server options', () => {
    expect(createServerBuildOptions(config)).toMatchObject({
      bundle: true,
      charset: 'utf8',
      entryPoints: [`${ROOT}/server/index.ts`],
      format: 'cjs',
      keepNames: true,
      outfile: `${ROOT}/dist/server/index.cjs`,
      platform: 'node',
      sourcemap: true,
    })
    expect(createServerBuildOptions(config).external).toEqual(['vite'])
  })

  it('externalizes configured server runtime packages alongside vite', () => {
    const configured = resolveApplicationConfig(ROOT, {
      build: {
        server: {
          external: ['sharp', '@scope/runtime/subpath'],
        },
      },
    })

    expect(createServerBuildOptions(configured).external).toEqual([
      'vite',
      'sharp',
      '@scope/runtime/subpath',
    ])
  })

  it('creates named unit, integration, browser, and e2e projects with decorator and CI defaults', () => {
    vi.stubEnv('CI', '')
    const testConfig = createTestConfig(config)
    const projects = testConfig.test?.projects

    expect(testConfig.test?.teardownTimeout).toBe(5_000)
    expect(testConfig.test?.reporters).toBeUndefined()
    expect(projects).toHaveLength(4)
    expect(projects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          plugins: expect.arrayContaining([
            expect.objectContaining({ name: 'typeferry-decorator-transform' }),
          ]),
          test: expect.objectContaining({
            name: 'unit',
            fileParallelism: false,
            testTimeout: 10_000,
            env: { NODE_ENV: 'test' },
          }),
        }),
        expect.objectContaining({
          test: expect.objectContaining({
            name: 'integration',
            fileParallelism: false,
            hookTimeout: 30_000,
          }),
        }),
        expect.objectContaining({
          test: expect.objectContaining({ name: 'browser', fileParallelism: false }),
        }),
        expect.objectContaining({
          test: expect.objectContaining({
            name: 'e2e',
            fileParallelism: false,
            testTimeout: 30_000,
            hookTimeout: 30_000,
            include: [
              '{client,common,server,test}/**/*.e2e.spec.ts',
              '{client,common,server,test}/**/*.e2e.spec.tsx',
            ],
          }),
        }),
      ]),
    )

    vi.stubEnv('CI', 'true')
    vi.stubEnv('VITEST_BROWSER', 'webkit')
    const ciTestConfig = createTestConfig(config)
    expect(ciTestConfig.test?.reporters).toEqual([
      'default',
      expect.any(BrowserCiCompletionReporter),
    ])
    expect(ciTestConfig.test?.projects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          test: expect.objectContaining({ name: 'integration', hookTimeout: 90_000 }),
        }),
        expect.objectContaining({
          test: expect.objectContaining({
            name: 'browser',
            maxWorkers: 1,
            browser: expect.objectContaining({
              instances: [{ browser: 'webkit' }],
            }),
          }),
        }),
        expect.objectContaining({
          test: expect.objectContaining({
            name: 'e2e',
            maxWorkers: 1,
            hookTimeout: 90_000,
            browser: expect.objectContaining({
              instances: [{ browser: 'webkit' }],
            }),
          }),
        }),
      ]),
    )

    vi.stubEnv('VITEST_BROWSER', 'safari')
    expect(() => createTestConfig(config)).toThrow()
  })

  it('resolves explicit and auto-discovered e2e setup and globalSetup files', () => {
    const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'typeferry-e2e-cfg-'))
    try {
      mkdirSync(path.join(tempRoot, 'test'), { recursive: true })
      const setupE2e = path.join(tempRoot, 'test', 'setup-e2e.ts')
      const globalSetupE2e = path.join(tempRoot, 'test', 'global-setup-e2e.ts')
      writeFileSync(setupE2e, '')
      writeFileSync(globalSetupE2e, '')

      const autoConfig = resolveApplicationConfig(tempRoot)
      const autoE2e = (createTestConfig(autoConfig).test?.projects ?? []).find(
        project =>
          typeof project === 'object' &&
          project !== null &&
          !(project instanceof Promise) &&
          project.test?.name === 'e2e',
      )
      expect(autoE2e).toMatchObject({
        test: {
          setupFiles: [setupE2e],
          globalSetup: [globalSetupE2e],
        },
      })

      const explicitConfig = resolveApplicationConfig(tempRoot, {
        test: {
          e2e: {
            globalSetup: ['test/custom-global.ts'],
          },
        },
      })
      const explicitE2e = (
        createTestConfig(explicitConfig).test?.projects ?? []
      ).find(
        project =>
          typeof project === 'object' &&
          project !== null &&
          !(project instanceof Promise) &&
          project.test?.name === 'e2e',
      )
      expect(explicitE2e).toMatchObject({
        test: {
          globalSetup: [path.join(tempRoot, 'test', 'custom-global.ts')],
        },
      })

      expect(() =>
        resolveApplicationConfig(tempRoot, {
          test: { e2e: { globalSetup: '../outside.ts' } },
        }),
      ).toThrow()
    } finally {
      rmSync(tempRoot, { force: true, recursive: true })
    }
  })

  it('applies typed application extensions after framework defaults', () => {
    const extended = resolveApplicationConfig(ROOT, defineConfig({
      extensions: {
        vite: viteConfig => ({
          ...viteConfig,
          define: { __APPLICATION__: JSON.stringify(true) },
        }),
        serverBuild: buildOptions => ({
          ...buildOptions,
          external: ['mongodb'],
        }),
        test: testConfig => ({
          ...testConfig,
          test: { ...testConfig.test, testTimeout: 12_000 },
        }),
      },
    }))

    expect(createViteConfig(extended, 'build').define).toEqual({
      __APPLICATION__: 'true',
    })
    expect(createServerBuildOptions(extended).external).toEqual(['mongodb'])
    expect(createTestConfig(extended).test?.testTimeout).toBe(12_000)
  })
})
