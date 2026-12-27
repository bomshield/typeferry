import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  ClientEvents,
  ClientRpcError,
  ClientTimeoutError,
  Presentation,
  TypeFerryEvents,
} from '../utils'
import { Client } from './client'
import { ClientHttpResponseError } from './client-http'

class FakeSocket extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3

  readyState = FakeSocket.OPEN
  readonly sent: string[] = []
  onopen: (() => void) | null = null
  onmessage: ((ev: MessageEvent) => void) | null = null
  onclose: ((ev: CloseEvent) => void) | null = null
  onerror: (() => void) | null = null

  constructor(readonly url: string) {
    super()
  }

  send(data: string): void {
    this.sent.push(data)
  }

  close(code = 1000): void {
    this.readyState = FakeSocket.CLOSED
    const event = Object.assign(new Event('close'), { code }) as CloseEvent
    this.onclose?.(event)
    this.dispatchEvent(event)
  }

  open(): void {
    this.readyState = FakeSocket.OPEN
    this.onopen?.()
  }

  receive(payload: unknown): void {
    this.onmessage?.({
      data: typeof payload === 'string' ? payload : Presentation.encode(payload),
    } as MessageEvent)
  }
}

const clients: Client[] = []

function track(client: Client): Client {
  clients.push(client)
  return client
}

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  for (const client of clients.splice(0)) {
    await client.close()
  }
})

describe('Client transport v0.44.0 extensions', () => {
  it('validates http.path and routes HTTP calls with configured credentials and byte limits', async () => {
    for (const badPath of ['/', 'api/__h', '/api/__h/', '/api?a=1', '/api#hash', '/api bad']) {
      expect(() =>
        new Client({
          backend: 'https://api.example.test',
          http: { path: badPath },
          ws: { autoConnect: false },
        }),
      ).toThrow(RangeError)
    }

    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const request = Presentation.decode<{ payload: { uuid: string } }>(String(init?.body))
      return new Response(
        Presentation.encode({
          type: 'result',
          uuid: request.payload.uuid,
          result: { ok: true },
        }),
      )
    })

    const client = track(
      new Client({
        backend: 'https://api.example.test',
        httpFetch: fetchFn,
        persistContext: false,
        defaultCallOptions: { http: true, httpFallback: false, timeout: 5_000 },
        http: {
          path: '/api/rpc/__h',
          credentials: 'same-origin',
          maxRequestBytes: 256,
          maxResponseBytes: 512,
        },
        ws: { autoConnect: false },
      }),
    )

    // HTTP call must not wait on WebSocket init when autoConnect is false.
    await expect(client.call('items.list', {})).resolves.toEqual({ ok: true })
    expect(fetchFn).toHaveBeenCalledWith(
      'https://api.example.test/api/rpc/__h',
      expect.objectContaining({ credentials: 'same-origin' }),
    )

    await expect(
      client.call('items.create', { body: 'x'.repeat(300) }),
    ).rejects.toThrow(/maximum byte limit/u)
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('rejects oversized streamed HTTP responses before buffering the entire body', async () => {
    let pulled = 0
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => {
      const encoder = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled += 1
          controller.enqueue(encoder.encode('x'.repeat(64)))
          if (pulled >= 10) controller.close()
        },
      })
      return new Response(stream, { status: 200 })
    })

    const client = track(
      new Client({
        backend: 'https://api.example.test',
        httpFetch: fetchFn,
        http: { maxResponseBytes: 100 },
        defaultCallOptions: { http: true, httpFallback: false },
        ws: { autoConnect: false },
      }),
    )

    await expect(client.call('items.huge', {})).rejects.toThrow(/maximum byte limit/u)
    expect(pulled).toBeLessThan(5)
  })

  it('decodes Presentation error envelopes into ClientRpcError on 200 and non-200 while keeping ClientHttpResponseError for raw bodies', async () => {
    const unauthorizedEvents: unknown[] = []
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          Presentation.encode({
            type: 'error',
            message: 'Session ended',
            errors: [{ code: 'unauthenticated', message: 'Session ended' }],
          }),
          { status: 401 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          Presentation.encode({
            type: 'error',
            message: 'Conflict',
            errors: [{ code: 'conflict', message: 'Already exists' }],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response('Bad Gateway', { status: 502, statusText: 'Bad Gateway' }))

    const client = track(
      new Client({
        backend: 'https://api.example.test',
        httpFetch: fetchFn,
        defaultCallOptions: { http: true, httpFallback: false },
        ws: { autoConnect: false },
      }),
    )
    client.on(ClientEvents.UNAUTHORIZED, payload => unauthorizedEvents.push(payload))

    await expect(client.call('items.list', {})).rejects.toMatchObject({
      name: 'ClientRpcError',
      type: 'error',
      code: 'unauthenticated',
      status: 401,
      message: 'Session ended',
    })
    expect(unauthorizedEvents).toEqual([{ status: 401, source: 'http' }])

    const secondError = await client.call('items.create', {}).catch(error => error)
    expect(secondError).toBeInstanceOf(ClientRpcError)
    expect(secondError).toMatchObject({
      code: 'conflict',
      status: 200,
      message: 'Already exists',
    })

    const thirdError = await client.call('items.list', {}).catch(error => error)
    expect(thirdError).toBeInstanceOf(ClientHttpResponseError)
    expect(thirdError).toMatchObject({ status: 502 })
  })

  it('verifies response uuid correlation and result envelope shape, and emits ClientTimeoutError on timeouts', async () => {
    vi.useFakeTimers()
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          Presentation.encode({ type: 'result', uuid: 'wrong-id', result: 1 }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          Presentation.encode({ type: 'result' }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          Presentation.encode({ type: 'unexpected' }),
        ),
      )
      .mockImplementationOnce(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
              once: true,
            })
          }),
      )

    const client = track(
      new Client({
        backend: 'https://api.example.test',
        httpFetch: fetchFn,
        defaultCallOptions: { http: true, httpFallback: false, timeout: 100 },
        ws: { autoConnect: false },
      }),
    )

    await expect(client.call('a', {})).rejects.toThrow(/uuid mismatch/u)
    await expect(client.call('b', {})).rejects.toThrow(/missing result/u)
    await expect(client.call('c', {})).rejects.toThrow(/Unexpected HTTP RPC response type/u)

    const pending = client.call('slow', {})
    const assertion = expect(pending).rejects.toBeInstanceOf(ClientTimeoutError)
    await vi.advanceTimersByTimeAsync(100)
    await assertion
  })

  it('resolves correlated HTTP RPC void results when result is omitted and rejects method mismatches', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async (_url, init) => {
        const request = Presentation.decode<{
          payload: { uuid: string; method: string }
        }>(String(init?.body))
        return new Response(
          Presentation.encode({
            type: 'result',
            uuid: request.payload.uuid,
            method: request.payload.method,
          }),
        )
      })
      .mockResolvedValueOnce(
        new Response(
          Presentation.encode({
            type: 'result',
            method: 'void.withoutUuid',
          }),
        ),
      )
      .mockImplementationOnce(async (_url, init) => {
        const request = Presentation.decode<{
          payload: { uuid: string; method: string }
        }>(String(init?.body))
        return new Response(
          Presentation.encode({
            type: 'result',
            uuid: request.payload.uuid,
            method: 'other.op',
          }),
        )
      })

    const client = track(
      new Client({
        backend: 'https://api.example.test',
        httpFetch: fetchFn,
        defaultCallOptions: { http: true, httpFallback: false },
        ws: { autoConnect: false },
      }),
    )

    await expect(client.call('void.op', {})).resolves.toBeUndefined()
    await expect(client.call('void.withoutUuid', {})).resolves.toBeUndefined()
    await expect(client.call('void.op', {})).rejects.toThrow(/missing result/u)
  })

  it('never touches localStorage when persistContext is false', async () => {
    const storage = {
      getItem: vi.fn(),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
      key: vi.fn(),
      length: 0,
    }
    vi.stubGlobal('localStorage', storage)

    const client = track(
      new Client({
        backend: 'https://api.example.test',
        persistContext: false,
        ws: { autoConnect: false },
      }),
    )
    client.setContext({ token: 'secret' })
    client.loadContext()
    client.clearContext()

    expect(storage.getItem).not.toHaveBeenCalled()
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(storage.removeItem).not.toHaveBeenCalled()
  })

  it('handles autoConnect: false, disconnectWhenIdle, authCloseCodes, oversized frames, handshake timeout, and unlimited fixed-delay reconnects', async () => {
    vi.useFakeTimers()
    const sockets: FakeSocket[] = []
    const unauthorized: unknown[] = []

    const client = track(
      new Client({
        backend: 'https://api.example.test',
        ws: {
          path: '/api/typeferry',
          autoConnect: false,
          disconnectWhenIdle: true,
          maxEventBytes: 128,
          handshakeTimeoutMs: 500,
          authCloseCodes: [4401],
          maxReconnectAttempts: Number.POSITIVE_INFINITY,
          reconnectDelayMs: 50,
          socketFactory: url => {
            const socket = new FakeSocket(url)
            sockets.push(socket)
            return socket as unknown as WebSocket
          },
        },
      }),
    )
    client.on(ClientEvents.UNAUTHORIZED, payload => unauthorized.push(payload))

    expect(sockets).toHaveLength(0)

    const ch = client.channel('deployments')!
    const subPromise = ch.subscribe('changed')
    expect(sockets).toHaveLength(1)
    expect(sockets[0]!.url).toContain('/api/typeferry?')

    // Stalled handshake restarts socket after handshakeTimeoutMs.
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(50)
    expect(sockets).toHaveLength(2)

    sockets[1]!.open()
    sockets[1]!.receive({ t: 'auth', authenticated: true })

    // Oversized frame restarts socket before decode.
    sockets[1]!.receive('x'.repeat(200))
    await vi.advanceTimersByTimeAsync(50)
    expect(sockets).toHaveLength(3)

    // Fixed-delay unlimited reconnects proceed beyond 10 attempts.
    for (let index = 0; index < 12; index += 1) {
      sockets.at(-1)!.close(1006)
      await vi.advanceTimersByTimeAsync(50)
    }
    expect(sockets.length).toBe(15)

    // Terminal auth close code stops reconnection and emits UNAUTHORIZED.
    sockets.at(-1)!.close(4401)
    await vi.advanceTimersByTimeAsync(200)
    expect(sockets.length).toBe(15)
    expect(unauthorized).toEqual([{ code: 4401, source: 'websocket' }])

    // Clean up pending subscribe promise.
    client.channel('deployments')!.cancelPendingCommits()
    await subPromise
  })

  it('serializes rpc:on commits across channels and emits SUBSCRIPTION_READY / SUBSCRIPTION_REJECTED', async () => {
    vi.useFakeTimers()
    const sockets: FakeSocket[] = []

    const client = track(
      new Client({
        backend: 'https://api.example.test',
        ws: {
          autoConnect: false,
          maxConcurrentSubscriptions: 1,
          socketFactory: url => {
            const socket = new FakeSocket(url)
            sockets.push(socket)
            return socket as unknown as WebSocket
          },
        },
      }),
    )

    const chA = client.channel('alpha')!
    const chB = client.channel('beta')!
    const ready: unknown[] = []
    const rejected: unknown[] = []
    chA.on(TypeFerryEvents.SUBSCRIPTION_READY, p => ready.push(p))
    chB.on(TypeFerryEvents.SUBSCRIPTION_REJECTED, p => rejected.push(p))

    const pA = chA.subscribe('updated')
    const pB = chB.subscribe('updated')

    sockets[0]!.open()
    sockets[0]!.receive({ t: 'auth', authenticated: true })
    await vi.advanceTimersByTimeAsync(100)

    const firstRpc = sockets[0]!.sent.map(raw => Presentation.decode<{ t: string; id: string; method: string; params: { channel: string } }>(raw))
    expect(firstRpc).toHaveLength(1)
    expect(firstRpc[0]!.method).toBe('rpc:on')

    sockets[0]!.receive({ t: 'rpc:res', id: firstRpc[0]!.id, result: { updated: true } })
    await vi.advanceTimersByTimeAsync(0)

    const afterFirst = sockets[0]!.sent.map(raw => Presentation.decode<{ t: string; id: string; method: string; params: { channel: string } }>(raw))
    expect(afterFirst).toHaveLength(2)
    sockets[0]!.receive({ t: 'rpc:res', id: afterFirst[1]!.id, result: { updated: false } })

    await Promise.all([pA, pB])
    expect(ready).toHaveLength(1)
    expect(rejected).toHaveLength(1)
  })

  it('probes idle connections with ping, clears on pong, and restarts on silence', async () => {
    vi.useFakeTimers()
    const sockets: FakeSocket[] = []

    const client = track(
      new Client({
        backend: 'https://api.example.test',
        ws: {
          autoConnect: true,
          reconnectDelayMs: 50,
          livenessProbe: {
            intervalMs: 1_000,
            jumpThresholdMs: 5_000,
            timeoutMs: 200,
          },
          socketFactory: url => {
            const socket = new FakeSocket(url)
            sockets.push(socket)
            return socket as unknown as WebSocket
          },
        },
      }),
    )

    sockets[0]!.open()
    sockets[0]!.receive({ t: 'auth', authenticated: true })

    client.probeConnection(true)
    expect(
      sockets[0]!.sent.some(raw => Presentation.decode<{ t: string }>(raw).t === 'ping'),
    ).toBe(true)

    // Receiving pong clears the probe deadline so the socket stays open.
    sockets[0]!.receive({ t: 'pong' })
    await vi.advanceTimersByTimeAsync(500)
    expect(sockets).toHaveLength(1)

    // Silence after a second probe restarts the socket.
    client.probeConnection(true)
    await vi.advanceTimersByTimeAsync(200)
    await vi.advanceTimersByTimeAsync(50)
    expect(sockets).toHaveLength(2)
  })

  it('emits UNAUTHORIZED on authenticated: false and skips initialize if listener closes client', async () => {
    const sockets: FakeSocket[] = []
    let unauthorizedCount = 0

    const client = track(
      new Client({
        backend: 'https://api.example.test',
        ws: {
          autoConnect: true,
          socketFactory: url => {
            const socket = new FakeSocket(url)
            sockets.push(socket)
            return socket as unknown as WebSocket
          },
        },
      }),
    )
    client.on(ClientEvents.UNAUTHORIZED, () => {
      unauthorizedCount += 1
      void client.close()
    })

    sockets[0]!.open()
    sockets[0]!.receive({ t: 'auth', authenticated: false })
    await Promise.resolve()

    expect(unauthorizedCount).toBe(1)
    expect(client.initialized).toBe(false)
  })

  it('closes the socket when disconnectWhenIdle is true and all events are unsubscribed', async () => {
    vi.useFakeTimers()
    const sockets: FakeSocket[] = []

    const client = track(
      new Client({
        backend: 'https://api.example.test',
        ws: {
          autoConnect: false,
          disconnectWhenIdle: true,
          socketFactory: url => {
            const socket = new FakeSocket(url)
            sockets.push(socket)
            return socket as unknown as WebSocket
          },
        },
      }),
    )

    const ch = client.channel('metrics')!
    const sub = ch.subscribe('tick')
    sockets[0]!.open()
    sockets[0]!.receive({ t: 'auth', authenticated: true })
    await vi.advanceTimersByTimeAsync(100)
    const rpcOn = Presentation.decode<{ id: string }>(sockets[0]!.sent[0]!)
    sockets[0]!.receive({ t: 'rpc:res', id: rpcOn.id, result: { tick: true } })
    await sub

    const unsub = ch.unsubscribe('tick')
    expect(sockets[0]!.readyState).toBe(FakeSocket.CLOSED)
    ch.cancelPendingCommits()
    await unsub
  })

  it('defers serialized rpc:on commits without deadlocking when auth takes longer than debounce', async () => {
    vi.useFakeTimers()
    const sockets: FakeSocket[] = []

    const client = track(
      new Client({
        backend: 'https://api.example.test',
        ws: {
          autoConnect: false,
          maxConcurrentSubscriptions: 1,
          socketFactory: url => {
            const socket = new FakeSocket(url)
            sockets.push(socket)
            return socket as unknown as WebSocket
          },
        },
      }),
    )

    const ch1 = client.channel('one')!
    const ch2 = client.channel('two')!
    const ch3 = client.channel('three')!
    const ready: string[] = []
    for (const ch of [ch1, ch2, ch3]) {
      ch.on(TypeFerryEvents.SUBSCRIPTION_READY, () => ready.push(ch.name))
    }

    const p1 = ch1.subscribe('changed')
    const p2 = ch2.subscribe('changed')
    const p3 = ch3.subscribe('changed')

    // Exceed the 100ms debounce before authentication finishes.
    await vi.advanceTimersByTimeAsync(250)
    expect(sockets).toHaveLength(1)
    expect(sockets[0]!.sent).toHaveLength(0)

    sockets[0]!.open()
    sockets[0]!.receive({ t: 'auth', authenticated: true })
    await vi.advanceTimersByTimeAsync(100)

    const decodeSent = () =>
      sockets[0]!.sent.map(raw =>
        Presentation.decode<{ id: string; method: string; params: { channel: string } }>(raw),
      )

    const sent1 = decodeSent()
    expect(sent1).toHaveLength(1)
    expect(sent1[0]!.method).toBe('rpc:on')

    sockets[0]!.receive({ t: 'rpc:res', id: sent1[0]!.id, result: { changed: true } })
    await vi.advanceTimersByTimeAsync(0)

    const sent2 = decodeSent()
    expect(sent2).toHaveLength(2)
    sockets[0]!.receive({ t: 'rpc:res', id: sent2[1]!.id, result: { changed: true } })
    await vi.advanceTimersByTimeAsync(0)

    const sent3 = decodeSent()
    expect(sent3).toHaveLength(3)
    sockets[0]!.receive({ t: 'rpc:res', id: sent3[2]!.id, result: { changed: true } })

    await expect(Promise.all([p1, p2, p3])).resolves.toEqual([
      { changed: true },
      { changed: true },
      { changed: true },
    ])
    expect(sent3.map(item => item.params.channel).sort()).toEqual(['one', 'three', 'two'])
    expect(ready.sort()).toEqual(['one', 'three', 'two'])
  })
})
