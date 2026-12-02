/**
 * Regression tests for bugs fixed after 1.3.1.
 *
 * Each test reproduces a defect that existed in 1.3.1 against the real
 * kernel / plugins, so it fails on the old code.
 */

import { vi } from 'vitest'
import { createAuthKeeper } from '../../src/factory'
import type { StorageAdapter } from '../../src/types'

function storageWith(tokens: Record<string, unknown>): StorageAdapter {
  const data = new Map<string, string>()
  data.set('tokens', JSON.stringify({ tokenType: 'Bearer', setAt: 0, refreshCount: 1, ...tokens }))
  return {
    get: (key) => data.get(key) ?? null,
    set: (key, value) => void data.set(key, value),
    remove: (key) => void data.delete(key),
    clear: () => data.clear(),
  }
}

describe('regressions 1.3.2', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('destroy() cancels event deliveries that have not run yet', async () => {
    vi.useFakeTimers()
    const auth = await createAuthKeeper({ autoRefresh: false, refreshToken: vi.fn() })
    const handler = vi.fn()
    auth.on('login', handler)
    auth.on('logout', handler)
    auth.setTokens({ accessToken: 'a', refreshToken: 'r' })
    auth.logout()

    auth.destroy()

    // 1.3.1 kept both delivery timers and called the handlers after destroy()
    expect(vi.getTimerCount()).toBe(0)
    await vi.runAllTimersAsync()
    expect(handler).not.toHaveBeenCalled()
  })

  it('delivers an event only to handlers subscribed when it was emitted', async () => {
    vi.useFakeTimers()
    const auth = await createAuthKeeper({ autoRefresh: false, refreshToken: vi.fn() })
    const early = vi.fn()
    auth.on('login', early)
    auth.setTokens({ accessToken: 'a', refreshToken: 'r' })
    const late = vi.fn()
    auth.on('login', late)
    auth.setTokens({ accessToken: 'b', refreshToken: 'r' })

    await vi.runAllTimersAsync()

    // 1.3.1 also gave the first login to the late handler
    expect(early).toHaveBeenCalledTimes(2)
    expect(late).toHaveBeenCalledTimes(1)
    expect(late.mock.calls[0]?.[0]).toMatchObject({ tokens: { accessToken: 'b' } })
    auth.destroy()
  })

  describe('expired tokens restored from storage', () => {
    it('are refreshed on start when a refresh token exists', async () => {
      let release!: () => void
      const gate = new Promise<void>((resolve) => (release = resolve))
      const refreshToken = vi.fn(async () => {
        await gate
        return { accessToken: 'fresh', refreshToken: 'r2', expiresIn: 3600 }
      })
      const auth = await createAuthKeeper({
        storage: storageWith({
          accessToken: 'old',
          refreshToken: 'r',
          expiresAt: Date.now() - 1000,
        }),
        refreshToken,
      })

      // 1.3.1 did not refresh: the user stayed logged out
      expect(refreshToken).toHaveBeenCalledWith('r')
      // auth.refresh() joins the start-up refresh
      const joined = auth.refresh()
      release()
      expect((await joined).accessToken).toBe('fresh')
      expect(refreshToken).toHaveBeenCalledTimes(1)
      expect(auth.isAuthenticated()).toBe(true)
      auth.destroy()
    })

    it('are not refreshed without a refresh token or with autoRefresh: false', async () => {
      const expired = Date.now() - 1000
      const refreshToken = vi.fn()
      const a = await createAuthKeeper({
        storage: storageWith({ accessToken: 'old', refreshToken: null, expiresAt: expired }),
        refreshToken,
      })
      const b = await createAuthKeeper({
        storage: storageWith({ accessToken: 'old', refreshToken: 'r', expiresAt: expired }),
        refreshToken,
        autoRefresh: false,
      })
      expect(refreshToken).not.toHaveBeenCalled()
      a.destroy()
      b.destroy()
    })

    it('report a failed start-up refresh through onError', async () => {
      vi.useFakeTimers()
      const onError = vi.fn()
      const auth = await createAuthKeeper({
        storage: storageWith({
          accessToken: 'old',
          refreshToken: 'r',
          expiresAt: Date.now() - 1000,
        }),
        refreshToken: () => Promise.reject(new Error('down')),
        onError,
      })
      await vi.runAllTimersAsync()
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'REFRESH_FAILED' }))
      auth.destroy()
    })
  })
})
