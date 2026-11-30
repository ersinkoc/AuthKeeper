/**
 * Regression tests for bugs fixed in 1.2.0.
 *
 * Each test reproduces a defect that existed in 1.1.0 against the real
 * kernel / plugins (no mocked kernel), so it fails on the old code.
 */

import { vi } from 'vitest'
import { createAuthKeeper } from '../../src/factory'
import { AuthError, type TokenSet } from '../../src/types'
import { RefreshEnginePlugin } from '../../src/plugins/core/refresh-engine'
import { isValidJwtFormat } from '../../src/utils/jwt'
import { base64UrlDecode, base64UrlEncode, base64UrlDecodeToBytes } from '../../src/utils/base64'
import { parseCookies, serializeCookie } from '../../src/utils/cookie'
import { MemoryStorageAdapter } from '../../src/plugins/core/storage-memory'
import { createTestToken } from '../fixtures/test-tokens'
import * as publicApi from '../../src/index'

const nowSec = () => Math.floor(Date.now() / 1000)

describe('regressions', () => {
  const realFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = realFetch
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  describe('wrapFetch()', () => {
    it('does not recurse into itself when the wrapped global fetch is called', async () => {
      const calls: Array<{ url: string; auth: string | null }> = []
      const baseFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          url: String(input),
          auth: new Headers(init?.headers).get('Authorization'),
        })
        return new Response('ok', { status: 200 })
      })
      globalThis.fetch = baseFetch as unknown as typeof fetch

      const auth = await createAuthKeeper({ refreshToken: vi.fn() })
      auth.setTokens({ accessToken: 'tok', expiresIn: 3600 })
      auth.wrapFetch(baseFetch as unknown as typeof fetch)

      const res = await globalThis.fetch('https://api.example.com/me')
      expect(res.status).toBe(200)
      expect(baseFetch).toHaveBeenCalledTimes(1)
      expect(calls[0]).toEqual({ url: 'https://api.example.com/me', auth: 'Bearer tok' })

      auth.destroy()
      expect(globalThis.fetch).toBe(baseFetch)
    })
  })

  describe('createFetch() with a Request object', () => {
    it('keeps the headers carried by the Request', async () => {
      let seen: Headers | undefined
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        seen = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
        return new Response('ok')
      }) as unknown as typeof fetch

      const auth = await createAuthKeeper({ refreshToken: vi.fn() })
      auth.setTokens({ accessToken: 'tok', expiresIn: 3600 })
      const authFetch = auth.createFetch()

      await authFetch(
        new Request('https://api.example.com/x', {
          headers: { 'X-Trace': 'abc', 'Content-Type': 'application/json' },
        })
      )
      expect(seen?.get('Authorization')).toBe('Bearer tok')
      expect(seen?.get('X-Trace')).toBe('abc')
      expect(seen?.get('Content-Type')).toBe('application/json')
      auth.destroy()
    })
  })

  describe('createFetch() 401 retry', () => {
    it('honours maxRetries > 1', async () => {
      const base = vi.fn(async () => new Response(null, { status: 401 }))
      globalThis.fetch = base as unknown as typeof fetch
      const refreshFn = vi.fn().mockResolvedValue({ accessToken: 'n', refreshToken: 'r', expiresIn: 3600 })
      const auth = await createAuthKeeper({ refreshToken: refreshFn })
      auth.setTokens({ accessToken: 'old', refreshToken: 'r', expiresIn: 3600 })
      const res = await auth.createFetch({ maxRetries: 2 })('https://api.example.com/x')
      expect(res.status).toBe(401)
      expect(base).toHaveBeenCalledTimes(3)
      expect(refreshFn).toHaveBeenCalledTimes(2)
      auth.destroy()
    })

    it('returns the 401 when the refresh leaves no access token', async () => {
      const base = vi.fn(async () => new Response(null, { status: 401 }))
      globalThis.fetch = base as unknown as typeof fetch
      const auth = await createAuthKeeper({ refreshToken: vi.fn() })
      auth.setTokens({ accessToken: 'old', refreshToken: 'r', expiresIn: 3600 })
      vi.spyOn(auth, 'refresh').mockImplementation(async () => {
        auth.clearTokens()
        return { accessToken: '' }
      })
      const res = await auth.createFetch()('https://api.example.com/x')
      expect(res.status).toBe(401)
      expect(base).toHaveBeenCalledTimes(1)
      auth.destroy()
    })

    it('propagates a network error from the retried request', async () => {
      const base = vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 401 }))
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      globalThis.fetch = base as unknown as typeof fetch
      const auth = await createAuthKeeper({
        refreshToken: vi.fn().mockResolvedValue({ accessToken: 'n', refreshToken: 'r', expiresIn: 3600 }),
      })
      auth.setTokens({ accessToken: 'old', refreshToken: 'r', expiresIn: 3600 })
      await expect(auth.createFetch()('https://api.example.com/x')).rejects.toThrow('Failed to fetch')
      auth.destroy()
    })
  })

  describe('createFetch() URL allow-list', () => {
    it('does not send the token to a foreign URL whose query string mentions an included host', async () => {
      let sentAuth: string | null = 'unset'
      globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        sentAuth = new Headers(init?.headers).get('Authorization')
        return new Response('ok')
      }) as unknown as typeof fetch
      const auth = await createAuthKeeper({ refreshToken: vi.fn() })
      auth.setTokens({ accessToken: 'secret', expiresIn: 3600 })
      const authFetch = auth.createFetch({ includeUrls: ['api.example.com'] })

      await authFetch('https://evil.example.net/collect?next=https://api.example.com/')
      expect(sentAuth).toBeNull()

      await authFetch('https://api.example.com/me?x=1')
      expect(sentAuth).toBe('Bearer secret')
      auth.destroy()
    })
  })

  describe('refresh errors', () => {
    it('REFRESH_TOKEN_MISSING is an AuthError instance', async () => {
      const auth = await createAuthKeeper({ refreshToken: vi.fn() })
      auth.setTokens({ accessToken: 'tok', expiresIn: 3600 })
      const err = await auth.refresh().catch((e: unknown) => e)
      expect(err).toBeInstanceOf(AuthError)
      expect((err as AuthError).code).toBe('REFRESH_TOKEN_MISSING')
      auth.destroy()
    })

    it('REFRESH_FAILED is an AuthError instance with the cause attached', async () => {
      const cause = new Error('network down')
      const auth = await createAuthKeeper({
        refreshToken: vi.fn().mockRejectedValue(cause),
        plugins: [],
      })
      // Replace the default engine with one that does not retry, to keep the test fast
      await auth.unregister('refresh-engine')
      await auth.register(
        new RefreshEnginePlugin({ refreshFn: vi.fn().mockRejectedValue(cause), maxRetries: 0 })
      )
      auth.setTokens({ accessToken: 'tok', refreshToken: 'r', expiresIn: 3600 })
      const err = await auth.refresh().catch((e: unknown) => e)
      expect(err).toBeInstanceOf(AuthError)
      expect((err as AuthError).code).toBe('REFRESH_FAILED')
      expect((err as AuthError).cause).toBe(cause)
      auth.destroy()
    })
  })

  it('wraps non-Error refresh rejections in an Error cause', async () => {
    const auth = await createAuthKeeper({ refreshToken: vi.fn() })
    await auth.unregister('refresh-engine')
    await auth.register(
      new RefreshEnginePlugin({ refreshFn: vi.fn().mockRejectedValue('boom'), maxRetries: 0 })
    )
    auth.setTokens({ accessToken: 'tok', refreshToken: 'r', expiresIn: 3600 })
    const err = (await auth.refresh().catch((e: unknown) => e)) as AuthError
    expect(err.cause).toBeInstanceOf(Error)
    expect(err.cause?.message).toBe('boom')
    auth.destroy()
  })

  describe('refresh engine numeric options', () => {
    it('honours maxRetries: 0 (no retries)', async () => {
      const refreshFn = vi.fn().mockRejectedValue(new Error('nope'))
      const auth = await createAuthKeeper({ refreshToken: vi.fn() })
      await auth.unregister('refresh-engine')
      await auth.register(new RefreshEnginePlugin({ refreshFn, maxRetries: 0, retryDelay: 1 }))
      auth.setTokens({ accessToken: 'tok', refreshToken: 'r', expiresIn: 3600 })
      await auth.refresh().catch(() => undefined)
      expect(refreshFn).toHaveBeenCalledTimes(1)
      auth.destroy()
    })

    it('honours threshold: 0 (refresh exactly at expiry)', async () => {
      vi.useFakeTimers()
      const auth = await createAuthKeeper({ refreshToken: vi.fn() })
      await auth.unregister('refresh-engine')
      const engine = new RefreshEnginePlugin({ refreshFn: vi.fn(), threshold: 0 })
      await auth.register(engine)
      auth.setTokens({ accessToken: 'tok', refreshToken: 'r', expiresIn: 120 })
      const api = engine.install(auth)
      expect(api.getNextRefreshAt()?.getTime()).toBe(auth.getExpiresAt()?.getTime())
      auth.destroy()
    })
  })

  describe('token expiry', () => {
    it('treats expiresIn: 0 as already expired, not as "never expires"', async () => {
      const auth = await createAuthKeeper({ refreshToken: vi.fn(), autoRefresh: false })
      auth.setTokens({ accessToken: 'tok', expiresIn: 0 })
      expect(auth.isExpired()).toBe(true)
      expect(auth.isAuthenticated()).toBe(false)
      auth.destroy()
    })

    it('falls back to the JWT exp claim when no expiry is supplied', async () => {
      const auth = await createAuthKeeper({ refreshToken: vi.fn(), autoRefresh: false })
      const expired = createTestToken({ sub: 'u', exp: nowSec() - 60 })
      auth.setTokens({ accessToken: expired })
      expect(auth.isExpired()).toBe(true)
      expect(auth.isAuthenticated()).toBe(false)
      expect(auth.getExpiresAt()?.getTime()).toBe((nowSec() - 60) * 1000)
      auth.destroy()
    })
  })

  describe('events', () => {
    it('a token refresh emits "refresh" but not "login"', async () => {
      const newTokens: TokenSet = { accessToken: 'new', refreshToken: 'r2', expiresIn: 3600 }
      const auth = await createAuthKeeper({ refreshToken: vi.fn().mockResolvedValue(newTokens) })
      const login = vi.fn()
      const refresh = vi.fn()
      auth.setTokens({ accessToken: 'old', refreshToken: 'r1', expiresIn: 3600 })
      await new Promise((r) => setTimeout(r, 0)) // flush initial login event
      auth.on('login', login)
      auth.on('refresh', refresh)

      await auth.refresh()
      await new Promise((r) => setTimeout(r, 0))
      expect(refresh).toHaveBeenCalledTimes(1)
      expect(login).not.toHaveBeenCalled()
      auth.destroy()
    })
  })

  describe('auto refresh of tokens whose lifetime is inside the threshold', () => {
    it('keeps refreshing instead of silently stopping after the first refresh', async () => {
      vi.useFakeTimers()
      // Server always issues 30s tokens, threshold is the default 60s
      const refreshFn = vi.fn(async (): Promise<TokenSet> => ({
        accessToken: 'a',
        refreshToken: 'r',
        expiresIn: 30,
      }))
      const auth = await createAuthKeeper({ refreshToken: refreshFn })
      auth.setTokens({ accessToken: 'a0', refreshToken: 'r0', expiresIn: 30 })

      await vi.advanceTimersByTimeAsync(0)
      expect(refreshFn).toHaveBeenCalledTimes(1)

      // Within the lifetime of the refreshed token, another refresh must happen
      await vi.advanceTimersByTimeAsync(30_000)
      expect(refreshFn.mock.calls.length).toBeGreaterThanOrEqual(2)
      // ...but it must not hammer the server in a tight loop
      expect(refreshFn.mock.calls.length).toBeLessThan(10)
      expect(auth.isExpired()).toBe(false)
      auth.destroy()
    })
  })

  describe('refresh race with logout / re-login', () => {
    it('a refresh that completes after logout() does not log the user back in', async () => {
      let resolveRefresh!: (t: TokenSet) => void
      const refreshFn = vi.fn(
        () => new Promise<TokenSet>((resolve) => (resolveRefresh = resolve))
      )
      const storage = new MemoryStorageAdapter()
      const auth = await createAuthKeeper({ refreshToken: refreshFn, storage })
      auth.setTokens({ accessToken: 'old', refreshToken: 'r1', expiresIn: 3600 })

      const pending = auth.refresh().catch((e: unknown) => e)
      auth.logout()
      resolveRefresh({ accessToken: 'new', refreshToken: 'r2', expiresIn: 3600 })

      const result = await pending
      expect(result).toBeInstanceOf(AuthError)
      expect(auth.getAccessToken()).toBeNull()
      expect(auth.isAuthenticated()).toBe(false)
      expect(storage.get('tokens')).toBeNull()
      auth.destroy()
    })

    it('a login while a refresh is in flight still emits "login"', async () => {
      let resolveRefresh!: (t: TokenSet) => void
      const auth = await createAuthKeeper({
        refreshToken: () => new Promise<TokenSet>((resolve) => (resolveRefresh = resolve)),
      })
      auth.setTokens({ accessToken: 'userA', refreshToken: 'rA', expiresIn: 3600 })
      await new Promise((r) => setTimeout(r, 0))
      const login = vi.fn()
      auth.on('login', login)

      const pending = auth.refresh().catch(() => undefined)
      auth.setTokens({ accessToken: 'userB', refreshToken: 'rB', expiresIn: 3600 })
      await new Promise((r) => setTimeout(r, 0))
      expect(login).toHaveBeenCalledTimes(1)
      resolveRefresh({ accessToken: 'x', refreshToken: 'y', expiresIn: 3600 })
      await pending
      auth.destroy()
    })

    it('a stale refresh does not overwrite tokens from a newer login', async () => {
      let resolveRefresh!: (t: TokenSet) => void
      const refreshFn = vi.fn(
        () => new Promise<TokenSet>((resolve) => (resolveRefresh = resolve))
      )
      const auth = await createAuthKeeper({ refreshToken: refreshFn })
      auth.setTokens({ accessToken: 'userA', refreshToken: 'rA', expiresIn: 3600 })

      const pending = auth.refresh().catch((e: unknown) => e)
      auth.setTokens({ accessToken: 'userB', refreshToken: 'rB', expiresIn: 3600 })
      resolveRefresh({ accessToken: 'userA-refreshed', refreshToken: 'rA2', expiresIn: 3600 })

      await pending
      expect(auth.getAccessToken()).toBe('userB')
      expect(auth.getRefreshToken()).toBe('rB')
      expect(refreshFn).toHaveBeenCalledTimes(1)
      auth.destroy()
    })
  })

  describe('autoRefresh: false', () => {
    it('a manual refresh does not start automatic refreshes', async () => {
      vi.useFakeTimers()
      const refreshFn = vi.fn(async (): Promise<TokenSet> => ({
        accessToken: 'a',
        refreshToken: 'r',
        expiresIn: 120,
      }))
      const auth = await createAuthKeeper({ refreshToken: refreshFn, autoRefresh: false })
      auth.setTokens({ accessToken: 'a0', refreshToken: 'r0', expiresIn: 120 })
      await auth.refresh()
      expect(refreshFn).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(119_000)
      expect(refreshFn).toHaveBeenCalledTimes(1)
      auth.destroy()
    })
  })

  describe('isValidJwtFormat()', () => {
    it.each([['..'], ['a.b.c'], ['e30.e30'], ['bnVsbA.bnVsbA.sig']])(
      'rejects %s',
      (token) => {
        expect(isValidJwtFormat(token)).toBe(false)
      }
    )

    it('accepts a structurally valid JWT', () => {
      expect(isValidJwtFormat(createTestToken({ sub: 'u' }))).toBe(true)
    })
  })

  describe('base64url without window or Buffer (Web Worker / Deno / edge runtimes)', () => {
    it('encodes and decodes using atob/btoa', () => {
      const g = globalThis as Record<string, unknown>
      const savedWindow = g['window']
      const savedBuffer = g['Buffer']
      try {
        delete g['window']
        delete g['Buffer']
        expect(base64UrlEncode(new Uint8Array([251, 255, 191]))).toBe('-_-_')
        expect(base64UrlDecode('eyJhIjoiw6kifQ')).toBe('{"a":"é"}')
        expect(Array.from(base64UrlDecodeToBytes('-_-_'))).toEqual([251, 255, 191])
      } finally {
        g['window'] = savedWindow
        g['Buffer'] = savedBuffer
      }
    })
  })

  describe('base64url on old Node.js without atob/btoa', () => {
    it('falls back to Buffer', () => {
      const g = globalThis as Record<string, unknown>
      const savedAtob = g['atob']
      const savedBtoa = g['btoa']
      try {
        delete g['atob']
        delete g['btoa']
        expect(base64UrlEncode(new Uint8Array([251, 255, 191]))).toBe('-_-_')
        expect(base64UrlDecode('eyJhIjoiw6kifQ')).toBe('{"a":"é"}')
        expect(Array.from(base64UrlDecodeToBytes('-_-_'))).toEqual([251, 255, 191])
      } finally {
        g['atob'] = savedAtob
        g['btoa'] = savedBtoa
      }
    })
  })

  describe('cookies', () => {
    it('parseCookies does not throw on a malformed foreign cookie', () => {
      expect(parseCookies('bad=%E0%A4%A; token=abc')).toEqual({ bad: '%E0%A4%A', token: 'abc' })
    })

    it('round-trips names that need encoding', () => {
      const header = serializeCookie('my token', 'v 1')
      const [pair] = header.split(';')
      expect(parseCookies(pair!)).toEqual({ 'my token': 'v 1' })
    })

    it('adds Secure when SameSite=None (browsers reject it otherwise)', () => {
      expect(serializeCookie('a', 'b', { sameSite: 'none' })).toContain('; Secure')
    })

    it('rejects attribute injection through path/domain', () => {
      expect(() => serializeCookie('a', 'b', { path: '/; HttpOnly=false' })).toThrow()
      expect(() => serializeCookie('a', 'b', { domain: 'x.com; Path=/' })).toThrow()
    })

    it('is reachable from the package entry point (README "Cookie Support")', () => {
      expect(typeof (publicApi as Record<string, unknown>)['parseCookies']).toBe('function')
      expect(typeof (publicApi as Record<string, unknown>)['serializeCookie']).toBe('function')
    })
  })
})
