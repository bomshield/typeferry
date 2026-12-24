export class PublicError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TypeFerry Error'
  }
}

export class SchemaValidationError extends Error {
  errors: string[] | undefined

  constructor(message: string, errors?: string[]) {
    super(message)
    this.name = 'Schema Validation Error'
    this.errors = errors
  }
}

/**
 * Structured error raised when an RPC endpoint returns a `Presentation`-encoded
 * `{ type: 'error', ... }` envelope on HTTP 200 or non-200 status codes.
 */
export class ClientRpcError extends Error {
  readonly type = 'error' as const
  readonly code: string | number
  readonly status?: number | undefined
  readonly errors?: readonly unknown[] | undefined

  constructor(
    message: string,
    code: string | number = 'rpc_error',
    options?: {
      readonly status?: number | undefined
      readonly errors?: readonly unknown[] | undefined
    },
  ) {
    super(message)
    this.name = 'ClientRpcError'
    this.code = code
    if (options?.status !== undefined) {
      this.status = options.status
    }
    if (options?.errors !== undefined) {
      this.errors = options.errors
    }
  }
}

/**
 * Error raised when a client RPC request exceeds its configured timeout budget.
 */
export class ClientTimeoutError extends Error {
  readonly code = 'timeout' as const

  constructor(message = 'TypeFerry: Request timed out') {
    super(message)
    this.name = 'ClientTimeoutError'
  }
}

/**
 * Error raised when an in-flight RPC rejects because its underlying client
 * socket closed or was retired before a response arrived.
 */
export class ConnectionLostError extends Error {
  readonly isTransportError = true as const

  constructor(message = 'Connection lost') {
    super(message)
    this.name = 'ConnectionLostError'
  }
}

/**
 * Returns true when an error represents an expected transport disconnect or
 * retirement rather than an application-level rejection.
 */
export function isTransportError(error: unknown): error is ConnectionLostError {
  if (error instanceof ConnectionLostError) return true
  if (!(error instanceof Error)) return false
  return (error as { isTransportError?: unknown }).isTransportError === true
}

export enum Errors {
  AUTHENTICATION_FAILED = 'Authentication Failed',
  EVENT_FORBIDDEN = 'Event Forbidden',
  EVENT_NOT_FOUND = 'Event Not Found',
  EVENT_NOT_PROVIDED = 'Event Not Provided',
  EVENT_NOT_SUBSCRIBED = 'Event Not Subscribed',
  INTERNAL_ERROR = 'Internal Error',
  INVALID_METHOD_NAME = 'Invalid Method Name',
  INVALID_PARAMS = 'Invalid Params',
  INVALID_REQUEST = 'Invalid Request',
  INVALID_TOKEN = 'Invalid Token',
  METHOD_FORBIDDEN = 'Method Forbidden',
  METHOD_NOT_FOUND = 'Method Not Found',
  METHOD_NOT_SPECIFIED = 'Method Not Specified',
  PARAMS_NOT_FOUND = 'Params Not Found',
  PARSE_ERROR = 'Parse Error',
  SUBSCRIPTION_ERROR = 'Subscription Error',
  RATE_LIMIT_EXCEEDED = 'Rate Limit Exceeded',
}
