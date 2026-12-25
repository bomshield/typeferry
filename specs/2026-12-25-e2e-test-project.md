# E2E Test Project (`typeferry test e2e`)

**Status:** Implemented  
**Date:** 2026-12-25  
**Scope:** `typeferry-ts` application CLI, configuration schema, Vitest runner, docs, and packed consumer verification.

## Outcome

Applications using TypeFerry gain a first-class fourth Vitest Playwright test project named `e2e` for end-to-end (E2E) test suites (`*.e2e.spec.ts(x)`), with its own configuration block (`test.e2e`), optional setup file (`test/setup-e2e.ts`), and optional `globalSetup` lifecycle hook (`test.e2e.globalSetup` or auto-discovered `test/global-setup-e2e.ts`). Bare `typeferry test` excludes `e2e` by default so routine local runs stay fast.

## Non-goals

- No wire protocol changes (`PROTOCOL.md`, `typeferry-py`, and `typeferry-go` stay unchanged).
- No new runtime or dev dependency (reuses Vitest and `@vitest/browser-playwright`).
- No mandatory built-in app server harness; applications own server/fixture startup inside their optional `globalSetup`.

## Contracts

### CLI and Project Selection

- `TestProjectName` is `'unit' | 'integration' | 'browser' | 'e2e'`.
- `typeferry test e2e [--watch] [-- vitest-args...]` runs only the `e2e` project.
- `DEFAULT_TEST_PROJECTS` is `['unit', 'integration', 'browser']`.
- Bare `typeferry test` (no project argument and no homogeneous spec-suffix arguments) runs `DEFAULT_TEST_PROJECTS` and excludes `e2e`.
- Passing explicit positional spec paths whose suffixes all match known conventions (`*.unit.spec.*`, `*.integration.spec.*`, `*.browser.spec.*`, `*.e2e.spec.*`) runs only the unique matched projects (so `typeferry test -- client/flow.e2e.spec.tsx` selects `['e2e']`).

### Configuration (`typeferry.config.ts`)

```ts
test?: {
  e2e?: {
    browser?: BrowserName              // default: 'chromium' (overridden by VITEST_BROWSER)
    timeout?: number                   // default: 30_000
    hookTimeout?: number               // optional; overrides default/CI hook timeout
    ciHookTimeout?: number             // default: 90_000
    maxWorkers?: number                // optional
    ciMaxWorkers?: number              // default: 1
    ciExitOnComplete?: boolean         // default: true
    globalSetup?: string | string[]    // contained relative paths; normalized to string[]
  }
}
```

- `test.e2e.globalSetup` is validated with `relativeContainedPathSchema` so paths cannot traverse outside the application root.
- When `test.e2e.globalSetup` is omitted or empty, TypeFerry auto-discovers `test/global-setup-e2e.ts` if present.
- `test.e2e.setupFiles` auto-discovers `test/setup-e2e.ts` if present.
- `VITEST_BROWSER` overrides both `test.browser.browser` and `test.e2e.browser`.
- `BrowserCiCompletionReporter` attaches in CI when either `test.browser.ciExitOnComplete` or `test.e2e.ciExitOnComplete` is `true`.

### Vitest Project Definition

- Name: `'e2e'`
- Include: `{client,common,server,test}/**/*.e2e.spec.{ts,tsx}`
- Browser: Playwright headless using resolved `e2e` browser instance, `fileParallelism: false`, `globals: true`, `screenshotFailures: false`.
- Plugins: `react()`, `tailwindcss()`.
- Aliases: `@`, `react`, `react-dom` matching the `browser` project.

## Security and Data Impact

`test.e2e.globalSetup` paths are constrained by `relativeContainedPathSchema` to stay inside the application root. Authentication, authorization, persisted data, runtime networking, and wire-protocol boundaries are unchanged.

## Acceptance Criteria

| Criterion | Verification Method |
| --- | --- |
| `typeferry test e2e` is accepted by the CLI and selects only the `e2e` project | `cli-arguments.unit.spec.ts` and `run-tests.unit.spec.ts` |
| Bare `typeferry test` excludes `e2e` while explicit `*.e2e.spec.*` paths run `e2e` | `run-tests.unit.spec.ts` and packed consumer smoke check in `scripts/verify-application-consumer.mjs` |
| `test.e2e` defaults, overrides, `globalSetup` normalization, path-traversal rejection, and `VITEST_BROWSER` override work | `config.unit.spec.ts` and `tool-config.unit.spec.ts` |
| Optional `test/setup-e2e.ts` and `test/global-setup-e2e.ts` auto-discover cleanly and `globalSetup` teardown executes without running on bare `typeferry test` | `tool-config.unit.spec.ts` and `scripts/verify-application-consumer.mjs` |
| Packaged consumer can run an `*.e2e.spec.tsx` test in headless Chromium with `globalSetup` providing context | `just verify-release` (`verify:consumer`) |
| Documentation, CLI usage, and packaged `dist/AGENTS.md` describe the four test projects accurately | Doc review and `scripts/verify-release-package.mjs` |

## Verification Evidence

All acceptance criteria passed via `just verify-release` (Node.js `24.19.0`, npm `11.17.0`):

- **CLI and project selection:** `src/application/cli-arguments.unit.spec.ts` (74 tests) and `src/application/run-tests.unit.spec.ts` (4 tests) passed.
- **Configuration, setup discovery, path containment, and `VITEST_BROWSER` override:** `src/application/config.unit.spec.ts` (61 tests) and `src/application/tool-config.unit.spec.ts` (6 tests) passed.
- **Full TypeScript package suites:** 234 unit files (2,564 tests), 21 Docker-backed MongoDB/Redis integration files (140 tests), and 12 Chromium browser files (41 tests) passed.
- **Packed consumer E2E verification (`verify:consumer`):** confirmed bare `npx typeferry test` excludes `e2e` (teardown marker absent), `npx typeferry test e2e` executes `globalSetup` -> Chromium `*.e2e.spec.tsx` -> teardown, and `npx typeferry test -- client/smoke.e2e.spec.tsx` infers `e2e`.
- **Package artifact validation (`scripts/verify-release-package.mjs`):** `typeferry@0.45.0` passed with 949 allowed files (764,135 bytes packed).
