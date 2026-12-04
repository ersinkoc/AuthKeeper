/**
 * Regression tests for bugs present in 1.6.3; each one failed before the fix.
 * Errors from user callbacks are reported, never thrown into library code
 * paths or left as unhandled rejections.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  AuthKeeperKernel,
  createAuthKeeper,
  createRefreshEnginePlugin,
  createTokenStorePlugin,
} from '../../src'

afterEach(() => {
  vi.restoreAllMocks()
})

const flush = () => new Promise((resolve) => setTimeout(resolve, 20))

function trackUnhandled() {
  const reasons: unknown[] = []
  const probe = (reason: unknown) => reasons.push(reason)
  process.on('unhandledRejection', probe)
  return { reasons, stop: () => process.off('unhandledRejection', probe) }
}

const failingStorage = () => ({
  get: () => null,
  set: () => {
    throw new Error('quota')
  },
  remove: () => {},
  clear: () => {},
})

describe('errors from user callbacks', () => {
  it('a throwing onError does not break the call that reported the error', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const auth = await createAuthKeeper({
      storage: failingStorage(),
      refreshToken: async () => ({ accessToken: 'x' }),
      autoRefresh: false,
      onError: () => {
        throw new Error('onError boom')
      },
    })
    const login = vi.fn()
    auth.on('login', login)

    expect(() => auth.setTokens({ accessToken: 'a' })).not.toThrow()
    await flush()
    expect(login).toHaveBeenCalledTimes(1)
    expect(log).toHaveBeenCalledWith('[AuthKeeper] Error in onError handler:', expect.any(Error))
    auth.destroy()
  })

  it('async onError and event handlers that reject are reported, not unhandled', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const unhandled = trackUnhandled()
    try {
      const auth = await createAuthKeeper({
        storage: failingStorage(),
        refreshToken: async () => ({ accessToken: 'x' }),
        autoRefresh: false,
        // eslint-disable-next-line @typescript-eslint/no-misused-promises -- async on purpose
        onError: async () => {
          throw new Error('onError async')
        },
      })
      auth.on('login', async () => {
        throw new Error('handler async')
      })
      auth.setTokens({ accessToken: 'a' })
      await flush()

      expect(unhandled.reasons).toEqual([])
      const messages = log.mock.calls.map((call) => String(call[0]))
      expect(messages).toContain('[AuthKeeper] Error in onError handler:')
      expect(messages).toContain('[AuthKeeper] Error in event handler for login:')
      auth.destroy()
    } finally {
      unhandled.stop()
    }
  })

  it('a throwing onRefreshSuccess / onSet does not turn a successful refresh into a failure', async () => {
    for (const which of ['onRefreshSuccess', 'onSet'] as const) {
      let calls = 0
      const refreshFn = vi.fn(async () => {
        calls++
        return { accessToken: `new${calls}`, refreshToken: `r${calls}` }
      })
      let sets = 0
      const kernel = new AuthKeeperKernel({ refreshToken: refreshFn, autoRefresh: false })
      const errors: string[] = []
      kernel.on('error', (event) =>
        errors.push(`${event.error.code}:${event.error.cause?.message}`),
      )
      await kernel.register(
        createTokenStorePlugin({
          onSet: () => {
            if (which === 'onSet' && sets++ > 0) throw new Error('callback')
          },
        }),
      )
      await kernel.register(
        createRefreshEnginePlugin({
          refreshFn,
          maxRetries: 1,
          retryDelay: 0,
          onRefreshSuccess: () => {
            if (which === 'onRefreshSuccess') throw new Error('callback')
          },
        }),
      )
      await kernel.init()
      kernel.setTokens({ accessToken: 'old', refreshToken: 'r0' })

      await expect(kernel.refresh()).resolves.toMatchObject({ accessToken: 'new1' })
      await flush()
      expect(refreshFn).toHaveBeenCalledTimes(1)
      expect(errors).toEqual(['CALLBACK_ERROR:callback'])
      kernel.destroy()
    }
  })

  it('a rejecting async onUnauthorized is reported, not unhandled', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('', { status: 401 }))
    const unhandled = trackUnhandled()
    try {
      const errors: string[] = []
      const auth = await createAuthKeeper({
        refreshToken: async () => ({ accessToken: 'x' }),
        autoRefresh: false,
        onError: (error) => errors.push(`${error.code}:${error.cause?.message}`),
      })
      auth.setTokens({ accessToken: 'a' })
      const authFetch = auth.createFetch({
        // eslint-disable-next-line @typescript-eslint/no-misused-promises -- async on purpose
        onUnauthorized: async () => {
          throw new Error('unauthorized')
        },
      })
      expect((await authFetch('https://api.example.com/x')).status).toBe(401)
      await flush()

      expect(unhandled.reasons).toEqual([])
      expect(errors).toContain('CALLBACK_ERROR:unauthorized')
      auth.destroy()
    } finally {
      unhandled.stop()
    }
  })
})
