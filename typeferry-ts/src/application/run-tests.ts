import { startVitest } from 'vitest/node'

import type { TestProjectName } from './cli-arguments'
import type { ResolvedApplicationConfig } from './config'
import { createTestConfig } from './test-config'

/**
 * Projects run by bare `typeferry test`. The `e2e` project runs only when
 * requested explicitly or when positional arguments match `*.e2e.spec.*`.
 */
export const DEFAULT_TEST_PROJECTS: readonly TestProjectName[] = [
  'unit',
  'integration',
  'browser',
]

const SUFFIX_TO_PROJECT: readonly (readonly [RegExp, TestProjectName])[] = [
  [/\.e2e\.spec\.[cm]?[jt]sx?$/iu, 'e2e'],
  [/\.browser\.spec\.[cm]?[jt]sx?$/iu, 'browser'],
  [/\.integration\.spec\.[cm]?[jt]sx?$/iu, 'integration'],
  [/\.unit\.spec\.[cm]?[jt]sx?$/iu, 'unit'],
]

/**
 * Infers a single Vitest project when explicit positional spec paths in
 * `testArguments` share a `.unit.spec.*`, `.integration.spec.*`,
 * `.browser.spec.*`, or `.e2e.spec.*` convention. Returns `undefined` when
 * paths span multiple projects or include non-file patterns.
 */
export function inferTestProjectFromArguments(
  testArguments: readonly string[],
): TestProjectName | undefined {
  let matchedProject: TestProjectName | undefined

  for (const argument of testArguments) {
    if (argument.startsWith('-')) continue

    const entry = SUFFIX_TO_PROJECT.find(([pattern]) => pattern.test(argument))
    if (entry === undefined) {
      return undefined
    }

    const project = entry[1]
    if (matchedProject !== undefined && matchedProject !== project) {
      return undefined
    }
    matchedProject = project
  }

  return matchedProject
}

/**
 * Selects the Vitest projects for a `typeferry test` invocation. Explicit
 * projects win; homogeneous spec-suffix arguments select the unique matching
 * projects (including `e2e`); otherwise `DEFAULT_TEST_PROJECTS` runs.
 */
export function resolveTestProjects(
  project: TestProjectName | undefined,
  testArguments: readonly string[],
): readonly TestProjectName[] {
  if (project !== undefined) return [project]

  const matched = new Set<TestProjectName>()
  let positionalCount = 0

  for (const argument of testArguments) {
    if (argument.startsWith('-')) continue
    positionalCount += 1

    const entry = SUFFIX_TO_PROJECT.find(([pattern]) => pattern.test(argument))
    if (entry === undefined) {
      return DEFAULT_TEST_PROJECTS
    }
    matched.add(entry[1])
  }

  return positionalCount > 0 ? [...matched] : DEFAULT_TEST_PROJECTS
}

export async function runTests(
  config: ResolvedApplicationConfig,
  project: TestProjectName | undefined,
  watch: boolean,
  testArguments: readonly string[],
): Promise<void> {
  prepareTestEnvironment()

  const resolvedProjects = resolveTestProjects(project, testArguments)

  const vitest = await startVitest(
    'test',
    [...testArguments],
    {
      project: [...resolvedProjects],
      root: config.root,
      run: !watch,
      watch,
    },
    createTestConfig(config),
  )

  if (!watch) await vitest.close()
}

export function prepareTestEnvironment(): void {
  if (!process.env['NODE_ENV']) process.env['NODE_ENV'] = 'test'
}
