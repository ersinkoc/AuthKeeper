/**
 * Regression tests for bugs fixed after 1.3.0.
 *
 * Each test reproduces a defect that existed in 1.3.0 against the real
 * kernel / plugins, so it fails on the old code.
 */

import { vi } from 'vitest'
import { createAuthKeeper } from '../../src/factory'
import { AuthKeeperKernel } from '../../src/kernel'
import { createTokenStorePlugin, createRefreshEnginePlugin } from '../../src/plugins/core'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

describe('regressions 1.3.1', () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  describe('401 retry', () => {
    it('does not refresh again for a 401 that arrives after another request refreshed', async () => {
      let refreshes = 0
      const auth = await createAuthKeeper({
        autoRefresh: false,
        refreshToken: async () => {
          refreshes++
          return {
            accessToken: `access-${refreshes + 1}`,
            refreshToken: `refresh-${refreshes + 1}`,
          }
        },
      })
      auth.setTokens({ accessToken: 'access-1', refreshToken: 'refresh-1' })

      // Responses to the first two requests are released by the test
      const gates = [deferred<void>(), deferred<void>()]
      const sent: Array<string | null> = []
      globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const n = sent.length
        const token = new Headers(init?.headers).get('Authorization')
        sent.push(token)
        if (n < 2) await gates[n].promise
        return new Response(null, { status: token === 'Bearer access-1' ? 401 : 200 })
      })
      const authFetch = auth.createFetch()

      const a = authFetch('https://api.test/a')
      const b = authFetch('https://api.test/b')
      gates[0].resolve()
      expect((await a).status).toBe(200)
      // b was sent with access-1 too; its 401 arrives after the refresh finished
      gates[1].resolve()
      expect((await b).status).toBe(200)

      // 1.3.0 refreshed a second time
      expect(refreshes).toBe(1)
      expect(sent).toEqual([
        'Bearer access-1',
        'Bearer access-1',
        'Bearer access-2',
        'Bearer access-2',
      ])
    })

    it('retries a request sent before login with the new token, without refreshing', async () => {
      const refreshToken = vi.fn()
      const auth = await createAuthKeeper({ autoRefresh: false, refreshToken })
      const gate = deferred<void>()
      const sent: Array<string | null> = []
      globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const token = new Headers(init?.headers).get('Authorization')
        sent.push(token)
        if (sent.length === 1) await gate.promise
        return new Response(null, { status: token ? 200 : 401 })
      })

      const pending = auth.createFetch()('https://api.test/x')
      auth.setTokens({ accessToken: 'access-9', refreshToken: 'r' })
      gate.resolve()

      expect((await pending).status).toBe(200)
      expect(refreshToken).not.toHaveBeenCalled()
      expect(sent).toEqual([null, 'Bearer access-9'])
    })
  })

  describe('refresh retry backoff', () => {
    it('refresh() after logout + new login refreshes the new session', async () => {
      vi.useFakeTimers()
      const seen: string[] = []
      const auth = await createAuthKeeper({
        autoRefresh: false,
        refreshToken: async (token) => {
          seen.push(token)
          if (token === 'refresh-old') throw new Error('server down')
          return { accessToken: 'access-new-2', refreshToken: 'refresh-new-2' }
        },
      })
      auth.setTokens({ accessToken: 'access-old', refreshToken: 'refresh-old' })
      const first = auth.refresh().catch((error: Error) => error.message)
      // The first attempt fails; a 1 s retry backoff is pending
      await vi.advanceTimersByTimeAsync(0)

      auth.logout()
      auth.setTokens({ accessToken: 'access-new', refreshToken: 'refresh-new' })

      // 1.3.0 returned the old session's refresh, which then failed as superseded
      const tokens = await auth.refresh()
      expect(tokens.accessToken).toBe('access-new-2')
      expect(seen).toEqual(['refresh-old', 'refresh-new'])

      // The old refresh gave up without waiting for its backoff
      expect(await first).toMatch(/Session changed/)
      expect(vi.getTimerCount()).toBe(0)
      expect(auth.getAccessToken()).toBe('access-new-2')

      // Concurrent calls for one session still share one refresh
      const [t1, t2] = await Promise.all([auth.refresh(), auth.refresh()])
      expect(t1).toBe(t2)
      expect(seen).toHaveLength(3)
      auth.destroy()
    })

    it('destroy() ends a pending backoff: no timer, no further attempt', async () => {
      vi.useFakeTimers()
      const refreshFn = vi.fn(async () => {
        throw new Error('server down')
      })
      const onRefreshStart = vi.fn()
      const kernel = new AuthKeeperKernel({ autoRefresh: false, refreshToken: refreshFn })
      await kernel.register(createTokenStorePlugin())
      await kernel.register(
        createRefreshEnginePlugin({ refreshFn, maxRetries: 1, retryDelay: 60_000, onRefreshStart }),
      )
      kernel.setTokens({ accessToken: 'a', refreshToken: 'r' })

      const pending = kernel.refresh().catch((error: Error) => error.message)
      await vi.advanceTimersByTimeAsync(0)
      kernel.destroy()

      // 1.3.0 kept the 60 s timer and then ran another attempt
      expect(vi.getTimerCount()).toBe(0)
      expect(await pending).toMatch(/Session changed/)
      await vi.runAllTimersAsync()
      expect(refreshFn).toHaveBeenCalledTimes(1)
      expect(onRefreshStart).toHaveBeenCalledTimes(1)
    })
  })
})
