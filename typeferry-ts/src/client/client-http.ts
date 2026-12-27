import { EJSON } from '../ejson'
import { getAbortReason, throwIfAborted } from '../utils/abort'
import {
  CLIENT_ID_HEADER_KEY,
  ClientEvents,
  ClientRpcError,
  ClientTimeoutError,
  PayloadType,
  Presentation,
  TOKEN_HEADER_KEY,
} from '../utils'
import type { Client } from './client'
import { LogLevel } from './logger'
import { resolveBackendOrigins } from './backend-origin'

type Resolve<T> = (value: T | PromiseLike<T>) => void
type Reject = (reason?: unknown) => void

/**
 * Optional configuration for the HTTP RPC transport used by `Client`.
 */
export interface HttpOptions {
  /**
   * Relative HTTP RPC endpoint path. Defaults to `'/__h'`.
   * Must start with `'/'` and exclude queries, fragments, whitespace,
   * control characters, and trailing slashes.
   */
  readonly path?: string | undefined
  /**
   * Fetch credentials mode applied to HTTP RPC calls. Defaults to `'include'`.
   */
  readonly credentials?: RequestCredentials | undefined
  /**
   * Maximum UTF-8 byte length permitted for an encoded HTTP RPC request body.
   */
  readonly maxRequestBytes?: number | undefined
  /**
   * Maximum UTF-8 byte length permitted for an HTTP RPC response body.
   */
  readonly maxResponseBytes?: number | undefined
  /**
   * Verify response correlation `uuid` and result envelope shape.
   * Defaults to `true`.
   */
  readonly verifyResponseCorrelation?: boolean | undefined
}

const DEFAULT_HTTP_PATH = '/__h'
const WHITESPACE_PATTERN = /\s/u
const textEncoder = new TextEncoder()

function hasWhitespaceOrControlChar(value: string): boolean {
  if (WHITESPACE_PATTERN.test(value)) return true
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function validateHttpPath(rawPath: string): string {
  if (
    !rawPath.startsWith('/') ||
    rawPath.length < 2 ||
    rawPath.endsWith('/') ||
    rawPath.includes('?') ||
    rawPath.includes('#') ||
    hasWhitespaceOrControlChar(rawPath)
  ) {
    throw new RangeError(
      `Invalid HTTP RPC path "${rawPath}": expected a non-root path starting with "/" without query, fragment, whitespace, control characters, or trailing slash`,
    )
  }
  return rawPath
}

function validatePositiveSafeInteger(
  value: number | undefined,
  label: string,
): number | undefined {
  if (value === undefined) return undefined
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${label} must be a positive safe integer`)
  }
  return value
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function tryDecodeErrorEnvelope(
  raw: string,
  status?: number,
): ClientRpcError | null {
  if (!raw) return null
  let decoded: unknown
  try {
    decoded = Presentation.decode<unknown>(raw)
  } catch {
    return null
  }
  if (!isPlainRecord(decoded) || decoded.type !== PayloadType.ERROR) {
    return null
  }

  const errors = Array.isArray(decoded.errors) ? decoded.errors : undefined
  const firstEntry = errors?.[0]
  const code =
    isPlainRecord(firstEntry) &&
    (typeof firstEntry.code === 'string' || typeof firstEntry.code === 'number')
      ? firstEntry.code
      : typeof decoded.code === 'string' || typeof decoded.code === 'number'
        ? decoded.code
        : 'rpc_error'
  const message =
    isPlainRecord(firstEntry) && typeof firstEntry.message === 'string'
      ? firstEntry.message.slice(0, 1000)
      : typeof decoded.message === 'string'
        ? decoded.message.slice(0, 1000)
        : 'RPC request failed'

  return new ClientRpcError(message, code, {
    ...(status !== undefined ? { status } : {}),
    ...(errors !== undefined ? { errors } : {}),
  })
}

async function readBoundedResponseText(
  response: Response,
  maxResponseBytes: number,
  signal?: AbortSignal,
): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) {
    const text = await response.text()
    if (textEncoder.encode(text).byteLength > maxResponseBytes) {
      throw new Error('TypeFerry: Response exceeds maximum byte limit')
    }
    return text
  }

  const decoder = new TextDecoder()
  const chunks: string[] = []
  let totalBytes = 0
  const abort = (): void => {
    void reader.cancel().catch(() => undefined)
  }
  signal?.addEventListener('abort', abort, { once: true })

  try {
    while (true) {
      throwIfAborted(signal)
      const { value, done } = await reader.read()
      if (done) break
      totalBytes += value.byteLength
      if (totalBytes > maxResponseBytes) {
        await reader.cancel().catch(() => undefined)
        throw new Error('TypeFerry: Response exceeds maximum byte limit')
      }
      chunks.push(decoder.decode(value, { stream: true }))
    }
    chunks.push(decoder.decode())
    return chunks.join('')
  } finally {
    signal?.removeEventListener('abort', abort)
    reader.releaseLock()
  }
}

/**
 * Preserves an unsuccessful HTTP response status across the RPC boundary.
 */
export class ClientHttpResponseError extends Error {
  readonly status: number

  /**
   * Creates a transport error without discarding the response status.
   */
  constructor(status: number, statusText: string, responseBody: string) {
    super(`${status} ${statusText}: ${JSON.stringify(responseBody)}`)
    this.name = 'ClientHttpResponseError'
    this.status = status
  }
}

/**
 * Owns cookie-bearing HTTP RPC requests for one TypeFerry client.
 */
export class ClientHttp {
  client: Client
  protocol: string
  host: string
  uri: string
  private readonly credentials: RequestCredentials
  private readonly maxRequestBytes: number | undefined
  private readonly maxResponseBytes: number | undefined
  private readonly verifyResponseCorrelation: boolean

  constructor(client: Client, options?: HttpOptions) {
    this.client = client
    const resolvedOptions = options ?? client.options.http
    const endpointPath =
      resolvedOptions?.path !== undefined
        ? validateHttpPath(resolvedOptions.path)
        : DEFAULT_HTTP_PATH
    this.credentials = resolvedOptions?.credentials ?? 'include'
    this.maxRequestBytes = validatePositiveSafeInteger(
      resolvedOptions?.maxRequestBytes,
      'http.maxRequestBytes',
    )
    this.maxResponseBytes = validatePositiveSafeInteger(
      resolvedOptions?.maxResponseBytes,
      'http.maxResponseBytes',
    )
    this.verifyResponseCorrelation =
      resolvedOptions?.verifyResponseCorrelation ?? true
    this.protocol = this.client.options.secure ? `https://` : `http://`

    /**
     * HTTP port for cookie-bearing requests (login, refresh).
     *
     * When `httpPort` is explicitly present in options (even if undefined),
     * use the page's own origin so cookies stay same-origin. In dev this
     * routes through Vite's proxy which forwards to the TypeFerry server.
     */
    const hasHttpPort = 'httpPort' in this.client.options
    if (this.client.options.backend) {
      this.host = resolveBackendOrigins(this.client.options.backend).httpOrigin
      this.protocol = new URL(this.host).protocol + '//'
    } else if (hasHttpPort && !this.client.options.httpPort) {
      // Use page origin (same-origin cookies via Vite proxy in dev)
      this.host =
        typeof window !== 'undefined'
          ? window.location.origin
          : `${this.protocol}${this.client.options.host}`
    } else {
      const port = this.client.options.httpPort ?? this.client.options.port
      this.host = port
        ? `${this.protocol}${this.client.options.host}:${port}`
        : `${this.protocol}${this.client.options.host}`
    }

    this.uri = `${this.host}${endpointPath}`
  }

  /** Strip sensitive keys (refresh tokens) from context before sending over the wire. */
  private stripSensitiveKeys(
    context: Record<string, unknown>,
  ): Record<string, unknown> {
    const { refreshToken: _, ...safe } = context
    return safe
  }

  async request<TResult = unknown>(
    payload: Record<string, unknown>,
    resolve: Resolve<TResult> | null,
    reject: Reject,
    signal?: AbortSignal,
    timeoutMs?: number,
  ) {
    let timer: ReturnType<typeof setTimeout> | undefined
    let forwardAbort: (() => void) | undefined
    let effectiveSignal = signal

    if (timeoutMs !== undefined && timeoutMs > 0) {
      const controller = new AbortController()
      if (signal) {
        if (signal.aborted) {
          controller.abort(getAbortReason(signal))
        } else {
          forwardAbort = (): void => controller.abort(getAbortReason(signal))
          signal.addEventListener('abort', forwardAbort, { once: true })
        }
      }
      timer = setTimeout(() => {
        controller.abort(new ClientTimeoutError())
      }, Math.max(0, timeoutMs))
      effectiveSignal = controller.signal
    }

    try {
      throwIfAborted(effectiveSignal)
      const body = EJSON.stringify({
        context: this.stripSensitiveKeys(this.client.context),
        payload,
      })

      if (
        this.maxRequestBytes !== undefined &&
        textEncoder.encode(body).byteLength > this.maxRequestBytes
      ) {
        return reject(
          new Error('TypeFerry: Request exceeds maximum byte limit'),
        )
      }

      const httpFetch = this.client.options.httpFetch ?? fetch
      const data = await httpFetch(this.uri, {
        method: 'POST',
        ...(effectiveSignal ? { signal: effectiveSignal } : {}),
        headers: {
          [CLIENT_ID_HEADER_KEY]: this.client.uuid,
          Accept: 'text/plain, */*',
          'Content-Type': 'text/plain',
          ...(this.client.context.token
            ? { [TOKEN_HEADER_KEY]: this.client.context.token }
            : {}),
        },
        credentials: this.credentials,
        body,
      })

      throwIfAborted(effectiveSignal)

      if (data.status === 401) {
        this.client.emit(ClientEvents.UNAUTHORIZED, {
          status: 401,
          source: 'http',
        })
      }

      if (data.status !== 200) {
        const errorText =
          this.maxResponseBytes !== undefined
            ? await readBoundedResponseText(
                data,
                this.maxResponseBytes,
                effectiveSignal,
              ).catch(() => '')
            : await data.text()
        const rpcError = tryDecodeErrorEnvelope(errorText, data.status)
        const error =
          rpcError ??
          new ClientHttpResponseError(data.status, data.statusText, errorText)

        this.client.logger.method(
          LogLevel.ERROR,
          'HTTP request failed',
          {
            status: data.status,
            statusText: data.statusText,
            method: payload.method,
            uri: this.uri,
          },
          error,
        )

        return reject(error)
      }

      if (payload.void) {
        resolve?.(undefined as TResult)
        return
      }
      if (!resolve) return

      const response =
        this.maxResponseBytes !== undefined
          ? await readBoundedResponseText(
              data,
              this.maxResponseBytes,
              effectiveSignal,
            )
          : await data.text()
      throwIfAborted(effectiveSignal)

      const decoded = Presentation.decode<
        Presentation.Payload & { result?: TResult; uuid?: unknown }
      >(response)

      this.client.emit(ClientEvents.INBOUND_MESSAGE, decoded)

      if (
        this.verifyResponseCorrelation &&
        isPlainRecord(decoded) &&
        decoded.uuid !== undefined &&
        payload.uuid !== undefined &&
        decoded.uuid !== payload.uuid
      ) {
        return reject(
          new Error('TypeFerry: Response correlation uuid mismatch'),
        )
      }

      if (isPlainRecord(decoded) && decoded.type === PayloadType.ERROR) {
        const rpcError =
          tryDecodeErrorEnvelope(response, data.status) ??
          new ClientRpcError('RPC request failed', 'rpc_error', {
            status: data.status,
          })
        return reject(rpcError)
      }

      if (this.verifyResponseCorrelation && isPlainRecord(decoded)) {
        if (
          decoded.type !== undefined &&
          decoded.type !== PayloadType.RESULT
        ) {
          return reject(
            new Error(
              `TypeFerry: Unexpected HTTP RPC response type "${String(decoded.type)}"`,
            ),
          )
        }
        const methodMatches =
          typeof payload.method === 'string' &&
          decoded.method === payload.method
        const methodMismatches =
          decoded.method !== undefined &&
          typeof payload.method === 'string' &&
          decoded.method !== payload.method
        const uuidMatches =
          typeof payload.uuid === 'string' && decoded.uuid === payload.uuid
        const isCorrelatedVoidResult =
          !methodMismatches && (methodMatches || uuidMatches)
        if (
          decoded.type === PayloadType.RESULT &&
          !('result' in decoded) &&
          !isCorrelatedVoidResult
        ) {
          return reject(
            new Error('TypeFerry: HTTP RPC result payload is missing result'),
          )
        }
      }

      resolve(decoded.result as TResult)
    } catch (error) {
      this.client.logger.method(
        LogLevel.ERROR,
        'HTTP request error',
        {
          method: payload.method,
          uri: this.uri,
        },
        error as Error,
      )

      return reject(error)
    } finally {
      if (timer) clearTimeout(timer)
      if (signal && forwardAbort) {
        signal.removeEventListener('abort', forwardAbort)
      }
    }
  }
}
