import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  DEFAULT_TEST_PROJECTS,
  inferTestProjectFromArguments,
  prepareTestEnvironment,
  resolveTestProjects,
} from './run-tests'

describe('application test environment', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('uses the conventional test environment when none is configured', () => {
    vi.stubEnv('NODE_ENV', '')

    prepareTestEnvironment()

    expect(process.env['NODE_ENV']).toBe('test')
  })

  it('preserves an explicitly configured environment', () => {
    vi.stubEnv('NODE_ENV', 'custom-test')

    prepareTestEnvironment()

    expect(process.env['NODE_ENV']).toBe('custom-test')
  })

  it('infers a single Vitest project from homogeneous spec suffixes', () => {
    expect(inferTestProjectFromArguments(['server/a.unit.spec.ts'])).toBe('unit')
    expect(
      inferTestProjectFromArguments([
        'server/a.integration.spec.ts',
        '--bail=1',
      ]),
    ).toBe('integration')
    expect(
      inferTestProjectFromArguments(['client/a.browser.spec.tsx']),
    ).toBe('browser')
    expect(inferTestProjectFromArguments(['client/a.e2e.spec.tsx'])).toBe('e2e')
    expect(
      inferTestProjectFromArguments([
        'server/a.unit.spec.ts',
        'server/b.integration.spec.ts',
      ]),
    ).toBeUndefined()
    expect(inferTestProjectFromArguments(['test/config/'])).toBeUndefined()
    expect(inferTestProjectFromArguments([])).toBeUndefined()
  })

  it('excludes e2e from bare runs while selecting explicit or path-matched projects', () => {
    expect(resolveTestProjects(undefined, [])).toEqual(DEFAULT_TEST_PROJECTS)
    expect(DEFAULT_TEST_PROJECTS).toEqual(['unit', 'integration', 'browser'])
    expect(resolveTestProjects('e2e', [])).toEqual(['e2e'])
    expect(resolveTestProjects(undefined, ['client/flow.e2e.spec.tsx'])).toEqual(
      ['e2e'],
    )
    expect(
      resolveTestProjects(undefined, [
        'client/card.browser.spec.tsx',
        'client/flow.e2e.spec.tsx',
      ]),
    ).toEqual(['browser', 'e2e'])
    expect(resolveTestProjects(undefined, ['client/'])).toEqual(
      DEFAULT_TEST_PROJECTS,
    )
  })
})
