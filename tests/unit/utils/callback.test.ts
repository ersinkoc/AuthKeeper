import { describe, it, expect, afterEach, vi } from 'vitest'
import { notify, reportCallbackError } from '../../../src/utils/callback'
import { AuthError, AuthKeeperKernel } from '../../../src'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('callback error reporting', () => {
  it('logs with the package prefix when there is no kernel', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    reportCallbackError(null, 'storage', 'onSet', 'plain string')
    expect(log).toHaveBeenCalledWith('[AuthKeeper] onSet callback failed:', 'plain string')
  })

  it('wraps a non-Error value as the cause', () => {
    const emit = vi.fn()
    notify({ emit } as unknown as AuthKeeperKernel, 'refresh', 'onRefreshStart', () => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- a non-Error throw on purpose
      throw 'nope'
    })
    const error = emit.mock.calls[0]?.[0].error as AuthError
    expect(error.code).toBe('CALLBACK_ERROR')
    expect(error.cause).toEqual(new Error('nope'))
  })

  it('the kernel logs an unhandled CALLBACK_ERROR without a cause as the error itself', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const kernel = new AuthKeeperKernel({ refreshToken: async () => ({ accessToken: 'x' }) })
    const error = new AuthError('CALLBACK_ERROR', 'custom callback failed')
    kernel.emit({ type: 'error', error, context: 'plugin', timestamp: 0 })
    expect(log).toHaveBeenCalledWith('[AuthKeeper] custom callback failed:', error)
    kernel.destroy()
  })
})
