import { existsSync } from 'node:fs'
import path from 'node:path'

import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { playwright } from '@vitest/browser-playwright'
import type {} from 'vitest/config'
import type { InlineConfig } from 'vite'

import { BrowserCiCompletionReporter } from './browser-ci-reporter'
import {
  parseBrowserName,
  type ResolvedApplicationConfig,
} from './config'
import { createDecoratorTransformPlugin } from './decorator-transform'

export type ApplicationTestConfig = InlineConfig

function isCiEnvironment(): boolean {
  const raw = process.env['CI']?.trim().toLowerCase()
  return Boolean(raw) && raw !== 'false' && raw !== '0'
}

function resolveBrowserInstanceName(
  defaultBrowser: ResolvedApplicationConfig['test']['browser']['browser'],
): 'chromium' | 'firefox' | 'webkit' {
  const override = process.env['VITEST_BROWSER']?.trim()
  return override ? parseBrowserName(override) : defaultBrowser
}

function resolveE2eGlobalSetup(config: ResolvedApplicationConfig): string[] {
  if (config.test.e2e.globalSetup.length > 0) {
    return config.test.e2e.globalSetup.map(entry =>
      path.resolve(config.root, entry),
    )
  }
  return optionalSetup(config.root, 'global-setup-e2e.ts')
}

export function createTestConfig(
  config: ResolvedApplicationConfig,
): ApplicationTestConfig {
  const alias = { '@': config.root }
  const projectRoots = '{client,common,server,test}'
  const isCi = isCiEnvironment()
  const integrationHookTimeout = isCi
    ? (config.test.integration.hookTimeout ?? config.test.integration.ciHookTimeout)
    : (config.test.integration.hookTimeout ?? config.test.integration.timeout)
  const browserMaxWorkers = isCi
    ? (config.test.browser.maxWorkers ?? config.test.browser.ciMaxWorkers)
    : config.test.browser.maxWorkers
  const browserName = resolveBrowserInstanceName(config.test.browser.browser)
  const e2eHookTimeout = isCi
    ? (config.test.e2e.hookTimeout ?? config.test.e2e.ciHookTimeout)
    : (config.test.e2e.hookTimeout ?? config.test.e2e.timeout)
  const e2eMaxWorkers = isCi
    ? (config.test.e2e.maxWorkers ?? config.test.e2e.ciMaxWorkers)
    : config.test.e2e.maxWorkers
  const e2eBrowserName = resolveBrowserInstanceName(config.test.e2e.browser)
  const e2eGlobalSetup = resolveE2eGlobalSetup(config)
  const shouldForceExitInCi =
    config.test.browser.ciExitOnComplete || config.test.e2e.ciExitOnComplete

  const testConfig: ApplicationTestConfig = {
    configFile: false,
    root: config.root,
    resolve: { alias },
    test: {
      teardownTimeout: config.test.teardownTimeout,
      ...(isCi && shouldForceExitInCi
        ? { reporters: ['default', new BrowserCiCompletionReporter()] }
        : {}),
      projects: [
        {
          plugins: [createDecoratorTransformPlugin()],
          resolve: { alias },
          test: {
            name: 'unit',
            fileParallelism: false,
            testTimeout: config.test.unit.timeout,
            env: { NODE_ENV: process.env['NODE_ENV'] ?? 'test' },
            include: [
              `${projectRoots}/**/*.unit.spec.ts`,
              `${projectRoots}/**/*.unit.spec.tsx`,
            ],
            setupFiles: optionalSetup(config.root, 'setup-unit.ts'),
          },
        },
        {
          plugins: [createDecoratorTransformPlugin()],
          resolve: { alias },
          test: {
            name: 'integration',
            fileParallelism: false,
            env: { NODE_ENV: process.env['NODE_ENV'] ?? 'test' },
            hookTimeout: integrationHookTimeout,
            include: [
              `${projectRoots}/**/*.integration.spec.ts`,
              `${projectRoots}/**/*.integration.spec.tsx`,
            ],
            setupFiles: optionalSetup(config.root, 'setup-integration.ts'),
            testTimeout: config.test.integration.timeout,
          },
        },
        {
          plugins: [react(), tailwindcss()],
          resolve: {
            alias: {
              ...alias,
              react: path.join(config.root, 'node_modules', 'react'),
              'react-dom': path.join(config.root, 'node_modules', 'react-dom'),
            },
          },
          test: {
            name: 'browser',
            fileParallelism: false,
            ...(browserMaxWorkers === undefined
              ? {}
              : { maxWorkers: browserMaxWorkers }),
            env: { NODE_ENV: process.env['NODE_ENV'] ?? 'test' },
            // Vitest's browser mock API requires globals when it is mirrored
            // through the public typeferry/test entry point.
            globals: true,
            browser: {
              enabled: true,
              headless: true,
              instances: [{ browser: browserName }],
              provider: playwright(),
              screenshotFailures: false,
            },
            include: [
              `${projectRoots}/**/*.browser.spec.ts`,
              `${projectRoots}/**/*.browser.spec.tsx`,
            ],
            setupFiles: optionalSetup(config.root, 'setup-browser.ts'),
          },
        },
        {
          plugins: [react(), tailwindcss()],
          resolve: {
            alias: {
              ...alias,
              react: path.join(config.root, 'node_modules', 'react'),
              'react-dom': path.join(config.root, 'node_modules', 'react-dom'),
            },
          },
          test: {
            name: 'e2e',
            fileParallelism: false,
            ...(e2eMaxWorkers === undefined ? {} : { maxWorkers: e2eMaxWorkers }),
            env: { NODE_ENV: process.env['NODE_ENV'] ?? 'test' },
            globals: true,
            testTimeout: config.test.e2e.timeout,
            hookTimeout: e2eHookTimeout,
            browser: {
              enabled: true,
              headless: true,
              instances: [{ browser: e2eBrowserName }],
              provider: playwright(),
              screenshotFailures: false,
            },
            include: [
              `${projectRoots}/**/*.e2e.spec.ts`,
              `${projectRoots}/**/*.e2e.spec.tsx`,
            ],
            setupFiles: optionalSetup(config.root, 'setup-e2e.ts'),
            ...(e2eGlobalSetup.length > 0
              ? { globalSetup: e2eGlobalSetup }
              : {}),
          },
        },
      ],
    },
  }

  return config.extensions.test?.(testConfig) ?? testConfig
}

function optionalSetup(root: string, fileName: string): string[] {
  const setupPath = path.join(root, 'test', fileName)
  return existsSync(setupPath) ? [setupPath] : []
}
