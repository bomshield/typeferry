# Core client calls

Use `Client` from `typeferry/client` and import the server contract with
`import type`. Reuse the existing `Client<MessageApi>` for calls such as
`await client.rpc.messages.list()`. The caller omits the injected client node.

Same-origin browsers can use the current origin. Check backend options in
Node or cross-origin apps. Let the connection owner handle shutdown. Handle
disconnects without automatically replaying writes whose outcome is unknown.

For cookie-only or external-backend transports, configure `http` (`path`,
`credentials`, `maxRequestBytes`, `maxResponseBytes`,
`verifyResponseCorrelation`), `persistContext: false`, `defaultCallOptions`,
and `ws` lifecycle options (`autoConnect`, `disconnectWhenIdle`,
`maxEventBytes`, `handshakeTimeoutMs`, `authCloseCodes`,
`maxReconnectAttempts`, `reconnectDelayMs`, `maxConcurrentSubscriptions`,
`livenessProbe`). Catch `ClientRpcError` and `ClientTimeoutError` from
`typeferry/client` and listen for `ClientEvents.UNAUTHORIZED`.

For local-first caches and ordered live streams, use `createSyncedResource`,
`settleOptimistic(id, snapshot, { activate: true })`, and
`createOrderedDeltaReconciler` from `typeferry/sync`.
