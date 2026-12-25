# TypeScript test projects

Use the app's wrapper for `typeferry test unit` with `*.unit.spec.ts`,
`typeferry test integration` with `*.integration.spec.ts`,
`typeferry test browser` with `*.browser.spec.tsx`, or `typeferry test e2e`
with `*.e2e.spec.ts(x)`. Bare `typeferry test` excludes `e2e` by default. Check
existing setup under `test/setup-<project>.ts` and optional
`test/global-setup-e2e.ts` (or `test.e2e.globalSetup`).

Use `typeferry/test` for Vitest APIs, `typeferry/test/server` for
`createMethodCaller` and integration helpers, and `typeferry/test/browser`
for browser gestures. Use global `vi` for browser mocks. Close handles
in teardown even after failures.
