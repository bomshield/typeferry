---
status: implemented
project: typeferry
project-root: /Users/leonardo/Repositories/typeferry
created: 2026-12-24
updated: 2026-12-24
owner: typeferry-ts (src/application, src/client)
decision:
supersedes:
superseded-by:
implementation:
  commits: []
  pull-request:
---

# External-Backend CLI Support and Configurable Client Transport (`v0.44.0`)

## Outcome

Applications backed by non-Node TypeFerry servers (such as Python or Go
services) can adopt the complete `typeferry` CLI toolchain (`build`, `develop`,
`lint`, `format`, `typecheck`, `test`, `smoke client`, `audit`, and `hooks`)
without maintaining a stub Node server entry point or standalone Vite/Vitest
configs. Browser applications using `typeferry/client` can also configure
custom RPC (Remote Procedure Call) paths, cookie-only stateless sessions, byte
limits, correlation verification, terminal authentication close codes, bounded
subscription concurrency, lazy/idle WebSocket lifetimes, and active sleep/wake
liveness probes directly through `ClientOptions`.

## Problem and evidence

Inspection of `typeferry` `v0.43.0` shows several gaps that force
external-backend and strict cookie-only applications to bypass the framework
CLI and reimplement `typeferry/client`:

1. **CLI assumes a Node server entry point:**
   - [`typeferry-ts/src/application/build.ts`](../typeferry-ts/src/application/build.ts)
     always calls `assertRequiredEntryPoints(config)` with `includeServer: true`,
     removes `dist/`, invokes esbuild for `server/index.ts`, and runs
     `checkServerBundleSyntax` for `web` targets.
   - [`typeferry-ts/src/application/develop.ts`](../typeferry-ts/src/application/develop.ts)
     always requires `server/index.ts`, compiles `dist/server/index.cjs`, and
     spawns a watched Node backend process.
2. **No staging output flag on `typeferry build`:**
   - [`typeferry-ts/src/application/cli-arguments.ts`](../typeferry-ts/src/application/cli-arguments.ts)
     accepts only an optional target (`ios`) on `build`. Applications cannot
     build into a temporary directory for CI (Continuous Integration) checks or
     atomic bundle publication without overwriting `dist/`.
   - [`typeferry-ts/src/application/vite-config.ts`](../typeferry-ts/src/application/vite-config.ts)
     and [`typeferry-ts/src/application/pwa-build.ts`](../typeferry-ts/src/application/pwa-build.ts)
     compute output directories with `path.join(config.root, config.paths.output, 'client')`,
     which fails for absolute staging paths.
3. **WebSocket development proxy is hardcoded:**
   - [`typeferry-ts/src/application/proxy.ts`](../typeferry-ts/src/application/proxy.ts)
     forwards HTTP requests matching `development.proxyRoutes`, but
     `isTypeFerryWebSocketUpgradePath` upgrades only `/typeferry-ws`.
     Applications serving WebSockets under another path prefix cannot use
     `typeferry develop`.
4. **PWA (Progressive Web App) `assetPatterns` and content-hash revision options:**
   - [`typeferry-ts/src/application/pwa-build.ts`](../typeferry-ts/src/application/pwa-build.ts)
     supports `CollectPwaWarmUrlsOptions.assetPatterns`, but
     [`typeferry-ts/src/application/config.ts`](../typeferry-ts/src/application/config.ts)
     omits `assetPatterns` from both `PwaBuildConfig` and `configSchema`.
   - `buildPwaServiceWorker` hardcodes `resolveBuildRevision(config.root, { allowFallback: true })`
     (Git `HEAD`), whereas standalone `createPwaVitePlugin` hashes built
     output (`computeContentRevision`). Uncommitted local rebuilds share the
     same Git `HEAD` and can serve stale Service Worker caches.
5. **Client transport lacks cookie-only, bounded, and serialized controls:**
   - [`typeferry-ts/src/client/client-http.ts`](../typeferry-ts/src/client/client-http.ts)
     hardcodes `/__h`, sends `credentials: 'include'`, has no request or
     response byte limits, does not verify response `uuid` correlation, rejects
     timeouts with plain `Error` instances, and rejects all non-200 responses
     with `ClientHttpResponseError` without decoding `Presentation`-encoded
     error envelopes.
   - [`typeferry-ts/src/client/client.ts`](../typeferry-ts/src/client/client.ts)
     always attaches `localStorage` to `ContextManager`, calls `connect()`
     eagerly in the constructor, waits for WebSocket `INITIALIZED` on `call()`
     unless `ignoreInit: true` (deadlocking HTTP calls when `autoConnect: false`),
     has no client-level `defaultCallOptions`, and dispatches
     `resubscribeAllChannels()` with unbounded `Promise.all(...)`.
   - [`typeferry-ts/src/client/client-socket.ts`](../typeferry-ts/src/client/client-socket.ts)
     instantiates global `WebSocket` directly, ignores `CloseEvent.code`,
     ignores `{ t: 'pong' }` frames in `handleMessage`, caps reconnects at
     `MAX_RECONNECT_ATTEMPTS = 10`, has no incoming frame byte cap, no
     handshake timeout, and no terminal authentication close-code handling
     (`handleClose` always reconnects unless `stopped`).
   - [`typeferry-ts/src/client/client-channel.ts`](../typeferry-ts/src/client/client-channel.ts)
     emits `COMMIT_PENDING_SUBSCRIPTIONS` after `rpc:on` settles but provides no
     cross-channel concurrency limit, no per-channel ready acknowledgement
     event, and no explicit failure signal when the server returns
     `{ [event]: false }` or omits an event key.
   - [`typeferry-ts/src/client/visibility-manager.ts`](../typeferry-ts/src/client/visibility-manager.ts)
     waits passively for server traffic after timer gaps instead of supporting
     an active `{ t: 'ping' }` probe with `online`/`pageshow`/`visibilitychange`
     and clock-jump triggers.

## Scope and non-goals

### In scope

- Additive, backwards-compatible `v0.44.0` extensions to:
  - `typeferry/config` (`server.mode`, `development.proxyRoutes[].ws`,
    `build.pwa.warmUrls.assetPatterns`, `build.pwa.revision`).
  - TypeFerry CLI (`typeferry build --out-dir <path>` with absolute-path
    resolution, external-backend behavior in `runBuild` and `runDevelop`).
  - `typeferry/client` (`ClientHttp` options, `ClientRpcError`,
    `ClientTimeoutError`, `persistContext`, `defaultCallOptions`, HTTP
    auto-skip of WebSocket init under `autoConnect: false`,
    `ClientEvents.UNAUTHORIZED`, `WebSocketOptions`
    lifecycle/bounding/reconnect/concurrency/liveness extensions,
    `pong` handling, `client.probeConnection`, and channel ready/rejection
    events).
- Unit and integration tests covering defaults, new options, and error paths.
- Documentation updates in `docs/typescript/application-framework.md`,
  `docs/typescript/client.md`, `docs/agents/application-development.md`, and
  `skills/typeferry/`.

### Non-goals

- Breaking changes to [`PROTOCOL.md`](../PROTOCOL.md) or existing Node-backend
  defaults.
- Removing or changing existing `Client` behavior when new options are omitted.
- Adding consumer-specific names, paths, domains, accounts, or conventions.
- Adding new production dependencies.

## Contracts

### Part A: Application CLI and configuration (`typeferry/config`)

#### 1. External-backend server mode

Add `server` to `TypeFerryConfig`:

```ts
export type ServerMode = 'node' | 'external'

export interface ServerConfig {
  readonly mode?: ServerMode | undefined
}
```

- Default: `mode: 'node'`.
- When `server.mode === 'external'`:
  - Config validation rejects non-empty `build.server.external` with a clear
    validation error because no Node server bundle is produced.
  - `runBuild` calls `assertRequiredEntryPoints(config, { includeServer: false })`,
    builds only `client/` into `<outDir>/client`, skips esbuild server bundling
    and `node --check`, runs `buildPwaServiceWorker`, and runs
    `extensions.afterBuild`.
  - `runDevelop` calls `assertRequiredEntryPoints(config, { includeServer: false })`,
    starts Vite with `createTypeFerryDevProxy` forwarding to
    `development.serverPort`, writes `dev.log`, skips backend compilation and
    Node spawning, and exits cleanly on `SHUTDOWN_SIGNALS`.
  - `runBuild` with `target === 'ios'` continues building `ios-web` without
    server checks.

#### 2. WebSocket proxy routes

Extend `DevelopmentProxyRoute` with:

```ts
export interface DevelopmentProxyRoute {
  readonly pathPrefix: string
  readonly hostnames?: readonly string[] | undefined
  readonly preserveHostHeader?: boolean | undefined
  readonly rewriteLocalhostCookies?: boolean | undefined
  readonly ws?: boolean | undefined
}
```

- Default: `ws: false`.
- `createTypeFerryDevProxy` upgrades requests matching either:
  - the default `/typeferry-ws` path, or
  - any route with `ws: true` whose `pathPrefix` matches by complete path
    segment and whose `hostnames` allowlist (if set) matches the request host.
- Vite's own HMR (Hot Module Replacement) WebSocket upgrade is never
  intercepted.
- When `preserveHostHeader: true` on a matched `ws: true` route, the outgoing
  upgrade request preserves the browser-facing `Host` header.

#### 3. Isolated build output (`typeferry build --out-dir <path>`)

- Add optional `--out-dir <path>` (and `--out-dir=<path>`) to `typeferry build`.
- Reject empty values, NUL bytes, and paths that resolve to `config.root` or an
  ancestor of `config.root`.
- Resolve relative paths against `process.cwd()`.
- Leave the configured default output directory (`dist/`) untouched when
  `--out-dir` is supplied.
- Clean only the resolved `<outDir>`, write `<outDir>/client` (and
  `<outDir>/server` when `server.mode === 'node'`), and emit the PWA service
  worker into `<outDir>/client`.
- Resolve `outputDir` with `path.resolve(config.root, outputDir)` (not
  `path.join`) in `runBuild`, `createViteConfig`, `createServerBuildOptions`,
  and `buildPwaServiceWorker` so absolute staging paths (such as temporary
  directories) work identically to relative paths.

#### 4. PWA `warmUrls.assetPatterns` and revision mode

- Add `readonly assetPatterns?: readonly RegExp[] | undefined` to
  `PwaBuildConfig.warmUrls` and `configSchema`.
- Forward `assetPatterns` from `buildPwaServiceWorker` into
  `collectPwaShellWarmUrls` so consumers can match hashed asset subsets without
  a custom Vite plugin.
- Add `readonly revision?: 'git' | 'content' | undefined` (default `'git'`) to
  `PwaBuildConfig` and `configSchema`. When set to `'content'`,
  `buildPwaServiceWorker` computes the revision using
  `computeContentRevision(clientOutputDir, warmUrls)` so uncommitted local
  rebuilds always bust the Service Worker cache.

### Part B: Client transport (`typeferry/client`)

#### 5. HTTP transport options and structured error decoding

Add `HttpOptions` to `ClientOptions`:

```ts
export interface HttpOptions {
  readonly path?: string | undefined
  readonly credentials?: RequestCredentials | undefined
  readonly maxRequestBytes?: number | undefined
  readonly maxResponseBytes?: number | undefined
  readonly verifyResponseCorrelation?: boolean | undefined
}
```

- `path`: defaults to `'/__h'`. Must start with `'/'`, contain no query (`?`),
  fragment (`#`), whitespace, control characters, or trailing slash.
- `credentials`: defaults to `'include'`.
- `maxRequestBytes`: positive safe integer. Reject before calling `fetch` when
  the UTF-8 byte length of the encoded body exceeds this cap.
- `maxResponseBytes`: positive safe integer. Read the response body via stream
  reader when available and abort/reject once accumulated UTF-8 bytes exceed
  this cap before buffering the full response.
- `verifyResponseCorrelation`: defaults to `true`. When a decoded response
  contains a correlation `uuid`, reject if it does not match the request `uuid`.
  Also reject if a `Presentation`-encoded result payload has an unexpected
  `type`, or omits `result` without matching correlation (`method` or `uuid`,
  with no mismatched `method`). Correlated void responses omitting `result`
  resolve to `undefined`.

Export `ClientRpcError` and `ClientTimeoutError` from `typeferry/client`:

```ts
export class ClientRpcError extends Error {
  readonly code: string | number
  readonly status?: number | undefined
  readonly errors?: readonly Record<string, unknown>[] | undefined
}

export class ClientTimeoutError extends Error {
  readonly code = 'timeout' as const
}
```

- Both `ClientHttp` request timeouts and `RequestLifetime` deadline timeouts
  reject with `ClientTimeoutError` so callers reliably distinguish timeouts
  from caller `AbortError` and network transport failures.
- When `ClientHttp` receives a `Presentation`-encoded `{ type: 'error', ... }`
  envelope on HTTP `200` or non-`200`, decode and reject with `ClientRpcError`
  (preserving HTTP `status`, the first entry's `code`/`message` when valid, and
  the `errors` array).
- When a non-`200` body is not a valid TypeFerry error envelope, continue
  rejecting with `ClientHttpResponseError`.
- Preserve `ClientHttpResponseError` status inspection when callers check HTTP
  status codes (including `401`).

#### 6. Stateless context, default call options, and auth loss event

Extend `ClientOptions`:

```ts
readonly http?: HttpOptions | undefined
readonly persistContext?: boolean | undefined
readonly defaultCallOptions?: Partial<CallOptions> | undefined
```

- `persistContext`: defaults to `true`. When `false`, `ContextManager` receives
  no `Storage` instance and never reads or writes `localStorage`.
- `defaultCallOptions`: merged beneath per-call `CallOptions` in `call()` and
  `void()`. Allows cookie-only HTTP-first apps to set
  `{ http: true, httpFallback: false, ignoreInit: true, timeout: ... }` once
  at client creation.
- When `opts.http === true` and `ws.autoConnect === false`, `call()` and
  `void()` automatically skip waiting for WebSocket `ClientEvents.INITIALIZED`
  so HTTP RPCs never deadlock before the first channel subscription opens a
  socket.
- Add `ClientEvents.UNAUTHORIZED` (`'unauthorized'`):
  - Emitted once per auth failure on HTTP `401`, server
    `{ t: 'auth', authenticated: false }`, or WebSocket close code listed in
    `ws.authCloseCodes`.
  - When triggered on the WebSocket, stops reconnection and clears pending
    subscriptions so retries cannot storm an expired session.

#### 7. WebSocket lifecycle, bounding, concurrency, and liveness probe

Extend `WebSocketOptions`:

```ts
export interface LivenessProbeOptions {
  readonly intervalMs?: number | undefined
  readonly jumpThresholdMs?: number | undefined
  readonly timeoutMs?: number | undefined
}

export interface WebSocketOptions {
  // existing fields preserved: path, disconnectOnPageHide, resolveHandshakeQuery, sendQueryToken
  readonly autoConnect?: boolean | undefined
  readonly disconnectWhenIdle?: boolean | undefined
  readonly socketFactory?: ((url: string) => WebSocket) | undefined
  readonly maxEventBytes?: number | undefined
  readonly handshakeTimeoutMs?: number | undefined
  readonly authCloseCodes?: readonly number[] | undefined
  readonly maxReconnectAttempts?: number | undefined
  readonly reconnectDelayMs?: number | undefined
  readonly maxConcurrentSubscriptions?: number | undefined
  readonly livenessProbe?: LivenessProbeOptions | undefined
}
```

- `autoConnect`: defaults to `true`. When `false`, constructing `Client` does
  not open a WebSocket until `connect()` is called or a channel subscribes.
- `disconnectWhenIdle`: defaults to `false`. When `true`, closes the active
  socket once every channel has zero subscribed events.
- `socketFactory`: defaults to `(url) => new WebSocket(url)`. Enables
  deterministic unit testing without monkey-patching global `WebSocket`.
- `maxEventBytes`: positive safe integer. Rejects and restarts the socket if an
  incoming frame's UTF-8 byte length exceeds this cap before calling
  `Presentation.decode`.
- `handshakeTimeoutMs`: positive safe integer. Restarts the socket if the
  initial `{ t: 'auth' }` handshake does not complete within this deadline.
- `authCloseCodes`: array of WebSocket close codes (for example `[4401]`).
  `ClientSocket.handleClose` receives `CloseEvent.code`; matching close events
  emit `ClientEvents.UNAUTHORIZED` and halt reconnection.
- `maxReconnectAttempts`: defaults to `10` (matching current behavior). Allows
  `Infinity` for long-lived applications that must keep retrying until the
  backend returns or the client closes.
- `reconnectDelayMs`: optional fixed reconnect delay in milliseconds for
  clients that prefer deterministic retry pacing instead of exponential backoff.
- `maxConcurrentSubscriptions`: positive safe integer limiting simultaneous
  in-flight `rpc:on` requests across all channels on both initial subscribe and
  `resubscribeAllChannels()`. Setting `1` strictly serializes subscription
  registrations behind acknowledgements so reconnects stay below strict server
  call caps.
- `livenessProbe`: enables active `{ t: 'ping' }` probes when the socket is
  idle or after wake signals (`online`, `pageshow`, `visibilitychange`, and
  periodic timer clock-jump detection when elapsed time reaches
  `jumpThresholdMs`). `ClientSocket.handleMessage` recognizes `{ t: 'pong' }`
  (`MessageType.PONG`) as valid server activity so `pong` clears the probe
  deadline. Restarts the socket if no server activity arrives within `timeoutMs`.
- Expose `client.probeConnection(force?: boolean): void` so callers can trigger
  a bounded liveness probe on demand.

#### 8. Channel acknowledgement and rejection events

- Extend `ClientChannel` to emit a structured event (for example
  `TypeFerryEvents.SUBSCRIPTION_READY` with `{ channel, events, result }`) each
  time `rpc:on` succeeds with `true` for every requested event on that channel
  on initial subscription or after reconnect.
- When `rpc:on` returns `false`, omits a requested event key, or throws, emit a
  structured rejection event (for example
  `TypeFerryEvents.SUBSCRIPTION_REJECTED` with `{ channel, events, result, error }`)
  instead of silently treating the channel as ready, so callers or the client
  can restart the socket or reconcile state.

## Design

```text
typeferry.config.ts
  server.mode = 'external' ──> runBuild: client/ + PWA -> <outDir>/client
                           └──> runDevelop: Vite + HTTP/WS proxy -> serverPort

Client (typeferry/client)
  ├── ClientHttp: configurable path, credentials, byte caps, uuid check, ClientRpcError
  ├── ContextManager: optional persistContext = false (zero localStorage I/O)
  ├── ClientSocket: autoConnect, disconnectWhenIdle, maxEventBytes,
  │                 handshakeTimeoutMs, authCloseCodes, socketFactory
  ├── Subscription coordinator: maxConcurrentSubscriptions FIFO queue
  └── VisibilityManager: optional active livenessProbe + probeConnection(force?)
```

## Security and data

- Persisted server data formats and wire protocol framing do not change.
- `http.path` rejects query strings, fragments, whitespace, and control
  characters to prevent URL confusion or path injection.
- `build --out-dir` rejects `config.root` and its ancestors so a misconfigured
  flag cannot delete repository sources.
- `maxRequestBytes`, `maxResponseBytes`, and `maxEventBytes` enforce explicit
  client-side memory bounds before decoding untrusted payloads.
- `persistContext: false` keeps cookie-only applications free of `localStorage`
  reads and writes.
- `authCloseCodes` and HTTP `401` halt automatic reconnection immediately via
  `ClientEvents.UNAUTHORIZED`, avoiding retry storms against revoked sessions.
- `ws: true` development proxy routes reuse the existing complete-segment path
  matching and optional `hostnames` allowlist from `proxy.ts`.

## Acceptance criteria

1. With `server: { mode: 'external' }`, `typeferry build` succeeds without
   `server/index.ts`, writes `<outDir>/client/`, emits the configured PWA
   service worker, and invokes `extensions.afterBuild` without running esbuild
   server bundling or `node --check`.
2. With `server: { mode: 'external' }`, config validation rejects non-empty
   `build.server.external`.
3. With `server: { mode: 'external' }`, `typeferry develop` starts Vite,
   proxies HTTP and `ws: true` WebSocket upgrades to `development.serverPort`
   without intercepting Vite HMR, spawns no Node backend, and exits cleanly on
   signal.
4. `typeferry build --out-dir <path>` writes output exclusively to `<path>`
   for both relative and absolute paths without modifying `dist/`, and rejects
   paths equal to or above the application root.
5. `build.pwa.warmUrls.assetPatterns` passes schema validation and selects
   matching hashed assets into `__OFFLINE_SHELL_WARM_URLS__`;
   `build.pwa.revision: 'content'` changes the emitted revision whenever built
   assets change even if Git `HEAD` is unchanged.
6. `Client` with `persistContext: false` never accesses `localStorage`.
7. `ClientHttp` routes to `http.path`, applies `http.credentials`, rejects
   oversized requests before calling `fetch`, rejects oversized streamed
   responses, rejects timeouts with `ClientTimeoutError` (`code: 'timeout'`),
   verifies response `uuid` correlation, and decodes `Presentation`-encoded
   error envelopes on both `200` and non-`200` statuses into `ClientRpcError`.
8. `Client` respects `defaultCallOptions` merged beneath per-call options, and
   HTTP calls never wait on WebSocket initialization when `ws.autoConnect` is
   `false`.
9. `ClientSocket` defers connection when `autoConnect: false`, closes when idle
   under `disconnectWhenIdle: true`, restarts on oversized events or stalled
   handshakes, honors `maxReconnectAttempts` (including `Infinity`) and
   `reconnectDelayMs`, reads `CloseEvent.code`, and emits
   `ClientEvents.UNAUTHORIZED` without reconnecting when closing with a code in
   `authCloseCodes` or receiving `authenticated: false`.
10. With `maxConcurrentSubscriptions: 1`, subscribing or reconnecting multiple
    channels issues at most one in-flight `rpc:on` call at a time, emits
    `SUBSCRIPTION_READY` when acknowledged `true`, and emits
    `SUBSCRIPTION_REJECTED` when an event returns `false` or fails.
11. With `livenessProbe` enabled, wake signals or timer jumps send `{ t: 'ping' }`,
    `{ t: 'pong' }` clears the probe timer as server activity, and silence past
    `timeoutMs` restarts the socket.
12. All existing `typeferry` Node-backend CLI and client tests pass unchanged
    when the new options are omitted.

## Risks and recovery

- **Subtle reconnect races:** Serializing `rpc:on` calls and adding
  `disconnectWhenIdle` interact with `VisibilityManager` and `retireConnection`.
  Keep a single generation counter in `ClientSocket` and verify cancellation
  under rapid subscribe/unsubscribe and disconnect cycles.
- **Non-200 error compatibility:** Existing consumers that check
  `error instanceof ClientHttpResponseError` must keep working for non-TypeFerry
  HTTP bodies (for example proxy 502 HTML/text). Only decode `ClientRpcError`
  when the response parses as a valid `Presentation` error envelope with
  `type: 'error'`.
- **Rollback:** All new options are strictly additive and default to prior
  behavior. Consumers can pin `v0.43.0` or omit the new fields to restore exact
  previous behavior.

## Execution checklist

- [x] Implement `server.mode`, `proxyRoutes[].ws`, `build --out-dir`
      (with `path.resolve` for absolute paths), `build.pwa.warmUrls.assetPatterns`,
      and `build.pwa.revision` (`'git' | 'content'`) with unit and integration
      tests.
- [x] Implement `ClientHttp` options, `ClientRpcError`, `ClientTimeoutError`,
      `persistContext`, `defaultCallOptions`, HTTP init skip under
      `autoConnect: false`, and `ClientEvents.UNAUTHORIZED` with unit tests.
- [x] Implement `WebSocketOptions` additions (`autoConnect`,
      `disconnectWhenIdle`, `socketFactory`, `maxEventBytes`,
      `handshakeTimeoutMs`, `authCloseCodes` via `CloseEvent.code`,
      `maxReconnectAttempts`, `reconnectDelayMs`, `maxConcurrentSubscriptions`,
      `livenessProbe` with `pong` handling), `probeConnection`, and channel
      ready/rejected events with unit tests.
- [x] Update `docs/typescript/application-framework.md`,
      `docs/typescript/client.md`, `docs/agents/application-development.md`, and
      `skills/typeferry/`.
- [x] Verify full `typeferry-ts` suite (`typecheck`, `lint`, `test`, `build`,
      `verify:consumer`, `verify-release-package.mjs`), verify zero consumer
      leaks, and prepare `v0.44.0` locally (push and immutable release tag
      deferred pending review).

## Verification results

Executed locally in `/Users/leonardo/Repositories/typeferry`:

- `just verify-release` (passed end-to-end):
  - `npm ci --no-audit --no-fund`: installed 426 packages under Node `24.19.0` / npm `11.17.0`.
  - `eslint src/`: passed with zero errors and zero warnings.
  - `tsc --noEmit`: passed with zero errors.
  - `test:unit`: `234` test files, `2562` tests passed.
  - `test:integration` (Docker MongoDB + Redis): `21` test files, `140` tests passed.
  - `test:browser` (Playwright): `12` test files, `41` tests passed.
  - `build`: succeeded (`dist/` emitted).
  - `verify:consumer`: packed consumer format, lint, typecheck, build, unit tests, and runtime smoke passed.
  - `scripts/verify-release-package.mjs`: `Verified typeferry@0.44.0: 949 allowed package files (762123 bytes packed).`
- `typeferry-ts` `npm audit --audit-level=low`: `found 0 vulnerabilities`.
- `template/` `npm audit --audit-level=low`:
  - Via `just audit-npm-dependencies`: failed with `EBADDEVENGINES` because root `.mise.toml` pins `npm = "11.17.0"`, overriding `template/.mise.toml` Node `26.15.1`'s bundled `npm 11.21.3`.
  - Directly with Node `26.15.1`'s bundled `npm 11.21.3` on `PATH`: `found 0 vulnerabilities`.
- Consumer-leak check across diff and untracked test files: zero matches.

Implementation note (no deviation from spec):
- `ClientRpcError` exposes `readonly type = 'error' as const` alongside `code`,
  `status`, and `errors: readonly unknown[]` to stay backwards-compatible with
  existing `type: 'error'` callers and `SchemaValidationError` arrays.
- `ClientChannel.commitPending` defers `rpc:on` commits when
  `client.initialized === false` and passes `ignoreInit: true` on committed
  calls so slow WebSocket authentication cannot deadlock
  `ws.maxConcurrentSubscriptions: 1` or emit duplicate `rpc:on` frames.
