/**
 * Reporting errors from user callbacks that are not part of the library's
 * own result
 */

import { AuthError, type AuthKeeper, type ErrorEvent } from '../types'

/**
 * Report a callback's error as an 'error' event (code CALLBACK_ERROR, the
 * original error as `cause`); the kernel logs it when nobody listens
 */
export function reportCallbackError(
  kernel: AuthKeeper | null | undefined,
  context: ErrorEvent['context'],
  name: string,
  error: unknown,
): void {
  const authError = new AuthError('CALLBACK_ERROR', `${name} callback failed`, {
    cause: error instanceof Error ? error : new Error(String(error)),
  })
  if (kernel && typeof kernel.emit === 'function') {
    kernel.emit({ type: 'error', error: authError, context, timestamp: Date.now() })
  } else {
    console.error(`[AuthKeeper] ${authError.message}:`, error)
  }
}

/** Give a promise returned by a callback a rejection handler */
export function reportRejection(
  result: unknown,
  kernel: AuthKeeper | null | undefined,
  context: ErrorEvent['context'],
  name: string,
): void {
  if (result && typeof (result as Promise<unknown>).then === 'function') {
    ;(result as Promise<unknown>).then(undefined, (error: unknown) =>
      reportCallbackError(kernel, context, name, error),
    )
  }
}

/**
 * Call a notification callback (`onRefreshSuccess`, `onSet`, ...). An error it
 * throws, or a promise it returns that rejects, is reported instead of
 * failing the operation that already succeeded.
 */
export function notify(
  kernel: AuthKeeper | null | undefined,
  context: ErrorEvent['context'],
  name: string,
  callback: () => unknown,
): void {
  try {
    reportRejection(callback(), kernel, context, name)
  } catch (error) {
    reportCallbackError(kernel, context, name, error)
  }
}
