export class PatienceError extends Error {
  readonly retryable: boolean;
  readonly retryAfterMs?: number;

  constructor(
    message: string,
    options?: { retryable?: boolean; retryAfterMs?: number; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "PatienceError";
    this.retryable = options?.retryable ?? false;
    if (options?.retryAfterMs !== undefined) {
      this.retryAfterMs = options.retryAfterMs;
    }
  }
}

export class RetryableError extends PatienceError {
  constructor(
    message: string,
    options?: { retryAfterMs?: number; cause?: unknown },
  ) {
    super(message, {
      retryable: true,
      retryAfterMs: options?.retryAfterMs,
      cause: options?.cause,
    });
    this.name = "RetryableError";
  }
}

export class PermanentError extends PatienceError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, { retryable: false, cause: options?.cause });
    this.name = "PermanentError";
  }
}

export function isRetryableError(error: unknown): boolean {
  if (error instanceof PatienceError) {
    return error.retryable;
  }
  // Unhandled errors are retryable by default (per spec).
  return true;
}

export function getRetryAfterMs(error: unknown): number | undefined {
  if (error instanceof PatienceError) {
    return error.retryAfterMs;
  }
  return undefined;
}

export function serializeError(error: unknown): {
  name: string;
  message: string;
  retryable: boolean;
  retryAfterMs?: number;
  stack?: string;
  cause?: unknown;
} {
  if (error instanceof PatienceError) {
    return {
      name: error.name,
      message: error.message,
      retryable: error.retryable,
      ...(error.retryAfterMs !== undefined
        ? { retryAfterMs: error.retryAfterMs }
        : {}),
      ...(error.stack !== undefined ? { stack: error.stack } : {}),
      ...(error.cause !== undefined ? { cause: error.cause } : {}),
    };
  }

  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      retryable: true,
      ...(error.stack !== undefined ? { stack: error.stack } : {}),
      ...(error.cause !== undefined ? { cause: error.cause } : {}),
    };
  }

  return {
    name: "Error",
    message: String(error),
    retryable: true,
  };
}
