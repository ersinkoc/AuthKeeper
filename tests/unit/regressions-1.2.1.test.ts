/**
 * Regression tests for bugs fixed in 1.2.1.
 *
 * Each test reproduces a defect that existed in 1.2.0 against the real
 * kernel / plugins, so it fails on the old code.
 */

import { vi } from 'vitest'
import { createAuthKeeper } from '../../src/factory'
import { AuthError, type AuthKeeper, type Plugin, type TokenSet } from '../../src/types'

const DAY = 24 * 3600

describe('regressions 1.2.1', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  describe('long-lived tokens (refresh delay above the setTimeout limit)', () => {
    it('does not refresh in a loop for a 30-day token', async () => {
      vi.useFakeTimers()
      let calls = 0
      const auth = await createAuthKeeper({
        refreshToken: async () => {
          calls++
          return { accessToken: `a${calls}`, refreshToken: 'r', expiresIn: 30 * DAY }
        },
      })
      auth.setTokens({ accessToken: 'a', refreshToken: 'r', expiresIn: 30 * DAY })

      await vi.advanceTimersByTimeAsync(1000)
      expect(calls).toBe(0)

      // Still nothing after the first ~24.8-day chunk
      await vi.advanceTimersByTimeAsync(25 * DAY * 1000)
      expect(calls).toBe(0)

      // Refreshes once, 60 s before expiry
      await vi.advanceTimersByTimeAsync(5 * DAY * 1000 - 60_000 - 1000)
      expect(calls).toBe(1)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(calls).toBe(1)

      auth.destroy()
    })

    it('logout during the waiting chunk cancels the refresh', async () => {
      vi.useFakeTimers()
      const refreshToken = vi.fn(async () => ({
        accessToken: 'n',
        refreshToken: 'r',
        expiresIn: 60 * DAY,
      }))
      const auth = await createAuthKeeper({ refreshToken })
      auth.setTokens({ accessToken: 'a', refreshToken: 'r', expiresIn: 60 * DAY })
      auth.logout()
      await vi.advanceTimersByTimeAsync(61 * DAY * 1000)
      expect(refreshToken).not.toHaveBeenCalled()
      auth.destroy()
    })
  })

  describe('clearTokens()', () => {
    it('cancels the scheduled refresh (no REFRESH_TOKEN_MISSING error later)', async () => {
      vi.useFakeTimers()
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
      const refreshToken = vi.fn(async () => ({
        accessToken: 'n',
        refreshToken: 'r',
        expiresIn: 3600,
      }))
      const onError = vi.fn()
      const auth = await createAuthKeeper({ refreshToken, refreshThreshold: 0, onError })
      auth.setTokens({ accessToken: 'a', refreshToken: 'r', expiresIn: 10 })
      auth.clearTokens()

      await vi.advanceTimersByTimeAsync(20_000)
      expect(refreshToken).not.toHaveBeenCalled()
      expect(onError).not.toHaveBeenCalled()
      expect(consoleError).not.toHaveBeenCalled()
      auth.destroy()
    })

    it('abandons a scheduled refresh retry quietly when the session is cleared during backoff', async () => {
      vi.useFakeTimers()
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
      const refreshToken = vi.fn(async (): Promise<TokenSet> => {
        throw new Error('network down')
      })
      const onError = vi.fn()
      const auth = await createAuthKeeper({ refreshToken, refreshThreshold: 0, onError })
      auth.setTokens({ accessToken: 'a', refreshToken: 'r', expiresIn: 10 })

      await vi.advanceTimersByTimeAsync(10_000) // scheduled refresh: first attempt fails
      expect(refreshToken).toHaveBeenCalledTimes(1)
      auth.clearTokens() // during the retry backoff
      await vi.advanceTimersByTimeAsync(60_000)

      expect(refreshToken).toHaveBeenCalledTimes(1)
      expect(onError).not.toHaveBeenCalled()
      expect(consoleError).not.toHaveBeenCalled()
      auth.destroy()
    })

    it('a manual refresh rejects as superseded when the session is cleared during backoff', async () => {
      vi.useFakeTimers()
      const auth = await createAuthKeeper({
        autoRefresh: false,
        refreshToken: async (): Promise<TokenSet> => {
          throw new Error('network down')
        },
      })
      auth.setTokens({ accessToken: 'a', refreshToken: 'r', expiresIn: 3600 })
      const result = auth.refresh().catch((e: unknown) => e)
      await vi.advanceTimersByTimeAsync(0)
      auth.clearTokens()
      await vi.advanceTimersByTimeAsync(10_000)
      const error = (await result) as AuthError
      expect(error).toBeInstanceOf(AuthError)
      expect(error.code).toBe('REFRESH_FAILED')
      expect(error.context).toEqual({ superseded: true })
      auth.destroy()
    })
  })

  describe('register()', () => {
    const badPlugin = (name: string): Plugin => ({
      name,
      version: '1.0.0',
      type: 'optional',
      install() {
        throw new Error('boom')
      },
    })

    it('is typed as returning a Promise', async () => {
      const auth: AuthKeeper = await createAuthKeeper({
        refreshToken: async () => ({ accessToken: 'x' }),
      })
      const result: Promise<void> = auth.register({
        name: 'ok',
        version: '1.0.0',
        type: 'optional',
        install() {},
      })
      await expect(result).resolves.toBeUndefined()
      const removed: Promise<void> = auth.unregister('ok')
      await expect(removed).resolves.toBeUndefined()
      auth.destroy()
    })

    it('reports an install failure as an error event instead of an unhandled rejection', async () => {
      const unhandled: unknown[] = []
      const onUnhandled = (reason: unknown) => unhandled.push(reason)
      process.on('unhandledRejection', onUnhandled)
      try {
        const onError = vi.fn()
        const auth = await createAuthKeeper({
          refreshToken: async () => ({ accessToken: 'x' }),
          onError,
        })
        const events: Array<{ context: string; code: string }> = []
        auth.on('error', (e) => events.push({ context: e.context, code: e.error.code }))

        void auth.register(badPlugin('bad')) // caller ignores the promise
        await new Promise((r) => setTimeout(r, 20))

        expect(unhandled).toEqual([])
        expect(events).toEqual([{ context: 'plugin', code: 'CONFIG_ERROR' }])
        expect(onError).toHaveBeenCalledTimes(1)
        auth.destroy()
      } finally {
        process.off('unhandledRejection', onUnhandled)
      }
    })

    it('rejects for callers that await it, and the plugin can be registered again', async () => {
      const auth = await createAuthKeeper({ refreshToken: async () => ({ accessToken: 'x' }) })
      await expect(auth.register(badPlugin('p'))).rejects.toThrow('Failed to install plugin "p"')
      expect(auth.listPlugins().map((p) => p.name)).not.toContain('p')
      await expect(
        auth.register({ name: 'p', version: '1.0.0', type: 'optional', install() {} }),
      ).resolves.toBeUndefined()
      expect(auth.listPlugins().find((p) => p.name === 'p')?.enabled).toBe(true)
      auth.destroy()
    })

    it('rejecting a duplicate name keeps the existing plugin', async () => {
      const auth = await createAuthKeeper({ refreshToken: async () => ({ accessToken: 'x' }) })
      await expect(
        auth.register({ name: 'token-store', version: '1.0.0', type: 'optional', install() {} }),
      ).rejects.toThrow('already registered')
      expect(auth.listPlugins().find((p) => p.name === 'token-store')?.enabled).toBe(true)
      auth.destroy()
    })
  })

  describe('getOptions()', () => {
    it('reports syncTabs: false while sync is inactive (memory storage is not shared by tabs)', async () => {
      const auth = await createAuthKeeper({ refreshToken: async () => ({ accessToken: 'x' }) })
      expect(auth.getOptions().syncTabs).toBe(false)
      auth.configure({ syncTabs: true })
      expect(auth.getOptions().syncTabs).toBe(false)
      auth.destroy()
    })
  })
})
