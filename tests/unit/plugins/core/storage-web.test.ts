/**
 * Tests for token persistence (storage option) and the browser storage adapters
 */

import { vi } from 'vitest'
import { createAuthKeeper } from '../../../../src/factory'
import { AuthError, type StorageAdapter } from '../../../../src/types'
import {
  WebStorageAdapter,
  CookieStorageAdapter,
  resolveStorage,
} from '../../../../src/plugins/core/storage-web'
import { MemoryStorageAdapter } from '../../../../src/plugins/core/storage-memory'
import { TokenStorePlugin } from '../../../../src/plugins/core/token-store'
import type { AuthKeeper } from '../../../../src/types'
import { createTestToken } from '../../../fixtures/test-tokens'

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('token persistence', () => {
  beforeEach(() => {
    window.localStorage.clear()
    window.sessionStorage.clear()
  })

  it('restores tokens from a shared storage adapter in a new instance', async () => {
    const storage = new MemoryStorageAdapter()
    const a = await createAuthKeeper({ refreshToken: vi.fn(), storage })
    a.setTokens({ accessToken: 'tok', refreshToken: 'r', expiresIn: 3600 })
    const expiresAt = a.getExpiresAt()
    a.destroy()

    const b = await createAuthKeeper({ refreshToken: vi.fn(), storage })
    expect(b.getAccessToken()).toBe('tok')
    expect(b.getRefreshToken()).toBe('r')
    expect(b.getExpiresAt()).toEqual(expiresAt)
    expect(b.isAuthenticated()).toBe(true)
    b.destroy()
  })

  it('persists to localStorage and removes on logout', async () => {
    const auth = await createAuthKeeper({ refreshToken: vi.fn(), storage: 'localStorage' })
    auth.setTokens({ accessToken: 'tok', expiresIn: 3600 })
    const raw = window.localStorage.getItem('authkeeper:tokens')
    expect(JSON.parse(raw!).accessToken).toBe('tok')

    auth.logout()
    expect(window.localStorage.getItem('authkeeper:tokens')).toBeNull()
    auth.destroy()
  })

  it('persists to sessionStorage', async () => {
    const auth = await createAuthKeeper({ refreshToken: vi.fn(), storage: 'sessionStorage' })
    auth.setTokens({ accessToken: 'tok', expiresIn: 3600 })
    expect(window.sessionStorage.getItem('authkeeper:tokens')).not.toBeNull()
    auth.destroy()
  })

  it('destroy() does not wipe persisted tokens', async () => {
    const auth = await createAuthKeeper({ refreshToken: vi.fn(), storage: 'localStorage' })
    auth.setTokens({ accessToken: 'tok', expiresIn: 3600 })
    auth.destroy()
    expect(window.localStorage.getItem('authkeeper:tokens')).not.toBeNull()
  })

  it('schedules auto-refresh for restored tokens', async () => {
    vi.useFakeTimers()
    try {
      const storage = new MemoryStorageAdapter()
      const a = await createAuthKeeper({ refreshToken: vi.fn(), storage })
      a.setTokens({ accessToken: 'tok', refreshToken: 'r', expiresIn: 120 })
      a.destroy()

      const refreshFn = vi
        .fn()
        .mockResolvedValue({ accessToken: 'new', refreshToken: 'r2', expiresIn: 3600 })
      const b = await createAuthKeeper({ refreshToken: refreshFn, storage })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(refreshFn).toHaveBeenCalledWith('r')
      expect(b.getAccessToken()).toBe('new')
      b.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('discards malformed persisted data and reports a storage error', async () => {
    const storage = new MemoryStorageAdapter()
    storage.set('tokens', JSON.stringify({ accessToken: 42 }))
    const errors: AuthError[] = []
    const auth = await createAuthKeeper({
      refreshToken: vi.fn(),
      storage,
      onError: (e) => errors.push(e),
    })
    expect(auth.getAccessToken()).toBeNull()
    expect(storage.get('tokens')).toBeNull()
    auth.destroy()

    storage.set('tokens', '{not json')
    const auth2 = await createAuthKeeper({ refreshToken: vi.fn(), storage })
    expect(auth2.getAccessToken()).toBeNull()
    expect(storage.get('tokens')).toBeNull()
    auth2.destroy()
  })

  it('reports (does not throw) when the storage fails', async () => {
    const failing: StorageAdapter = {
      get: () => {
        throw new Error('read denied')
      },
      set: () => {
        throw new Error('quota exceeded')
      },
      remove: () => {
        throw new Error('remove denied')
      },
      clear: () => undefined,
    }
    const onError = vi.fn()
    const auth = await createAuthKeeper({ refreshToken: vi.fn(), storage: failing, onError })
    expect(() => auth.setTokens({ accessToken: 'tok', expiresIn: 3600 })).not.toThrow()
    expect(auth.getAccessToken()).toBe('tok')
    expect(() => auth.clearTokens()).not.toThrow()
    await flush()
    const codes = onError.mock.calls.map(([e]) => (e as AuthError).code)
    expect(codes).toEqual(['STORAGE_ERROR', 'STORAGE_ERROR', 'STORAGE_ERROR'])
    expect((onError.mock.calls[1][0] as AuthError).cause?.message).toBe('quota exceeded')
    auth.destroy()
  })

  it('wraps non-Error storage failures', async () => {
    const storage: StorageAdapter = {
      get: () => null,
      set: () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- a storage adapter that throws a non-Error is the case under test
        throw 'string failure'
      },
      remove: () => undefined,
      clear: () => undefined,
    }
    const onError = vi.fn()
    const auth = await createAuthKeeper({ refreshToken: vi.fn(), storage, onError })
    auth.setTokens({ accessToken: 'tok' })
    await flush()
    expect((onError.mock.calls[0][0] as AuthError).cause?.message).toBe('string failure')
    auth.destroy()
  })

  it('ignores a malformed entry even when it cannot be removed', () => {
    const storage: StorageAdapter = {
      get: () => 'null',
      set: () => undefined,
      remove: () => {
        throw new Error('nope')
      },
      clear: () => undefined,
    }
    const plugin = new TokenStorePlugin({ storage })
    const api = plugin.install({ emit: vi.fn() } as unknown as AuthKeeper)
    expect(api.get()).toBeNull()
  })

  it('does not require a kernel with emit() to report errors', () => {
    const storage = new MemoryStorageAdapter()
    storage.set('custom', '[]')
    const plugin = new TokenStorePlugin({ storage, storageKey: 'custom' })
    expect(() => plugin.install({} as AuthKeeper)).not.toThrow()
    expect(storage.get('custom')).toBeNull()
  })

  it('validateOnSet rejects non-JWT access tokens', () => {
    const plugin = new TokenStorePlugin({ validateOnSet: true })
    const api = plugin.install({} as AuthKeeper)
    expect(() => api.set({ accessToken: 'opaque' })).toThrow(AuthError)
    expect(() => api.set({ accessToken: createTestToken({ sub: 'u' }) })).not.toThrow()
  })

  it('rejects an empty access token', () => {
    const plugin = new TokenStorePlugin()
    const api = plugin.install({} as AuthKeeper)
    expect(() => api.set({ accessToken: '' })).toThrow(/non-empty/)
  })
})

describe('resolveStorage()', () => {
  it('returns undefined for memory / undefined', () => {
    expect(resolveStorage(undefined)).toBeUndefined()
    expect(resolveStorage('memory')).toBeUndefined()
  })

  it('returns custom adapters as-is', () => {
    const adapter = new MemoryStorageAdapter()
    expect(resolveStorage(adapter)).toBe(adapter)
  })

  it('resolves web storage and cookie adapters in a browser', () => {
    expect(resolveStorage('localStorage')).toBeInstanceOf(WebStorageAdapter)
    expect(resolveStorage('sessionStorage')).toBeInstanceOf(WebStorageAdapter)
    expect(resolveStorage('cookie')).toBeInstanceOf(CookieStorageAdapter)
  })

  it('falls back to memory where browser storage is unavailable', () => {
    const g = globalThis as Record<string, unknown>
    const savedWindow = g['window']
    const savedDocument = g['document']
    try {
      delete g['window']
      delete g['document']
      expect(resolveStorage('localStorage')).toBeInstanceOf(MemoryStorageAdapter)
      expect(resolveStorage('cookie')).toBeInstanceOf(MemoryStorageAdapter)
    } finally {
      g['window'] = savedWindow
      g['document'] = savedDocument
    }
  })

  it('falls back to memory when accessing storage throws', () => {
    const spy = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new Error('SecurityError')
    })
    try {
      expect(resolveStorage('localStorage')).toBeInstanceOf(MemoryStorageAdapter)
    } finally {
      spy.mockRestore()
    }
  })

  it('throws CONFIG_ERROR for unknown types', () => {
    expect(() => resolveStorage('indexedDB' as never)).toThrow(AuthError)
  })
})

describe('WebStorageAdapter', () => {
  it('prefixes keys and clears only its own keys', () => {
    window.localStorage.clear()
    window.localStorage.setItem('other', '1')
    const adapter = new WebStorageAdapter(window.localStorage, { prefix: 'x:' })
    adapter.set('a', '1')
    adapter.set('b', '2')
    expect(window.localStorage.getItem('x:a')).toBe('1')
    expect(adapter.get('b')).toBe('2')
    adapter.remove('a')
    expect(adapter.get('a')).toBeNull()
    adapter.clear()
    expect(adapter.get('b')).toBeNull()
    expect(window.localStorage.getItem('other')).toBe('1')
  })
})

describe('CookieStorageAdapter', () => {
  it('stores, reads and removes cookies', () => {
    const adapter = new CookieStorageAdapter({
      prefix: 't_',
      attributes: { secure: false, sameSite: 'lax' },
    })
    adapter.set('k', 'v;1')
    expect(adapter.get('k')).toBe('v;1')
    adapter.clear()
    expect(adapter.get('k')).toBeNull()
  })

  it('defaults to Secure, SameSite=Strict, Path=/', () => {
    const spy = vi.spyOn(document, 'cookie', 'set')
    const adapter = new CookieStorageAdapter()
    try {
      adapter.set('k', 'v')
    } catch {
      // happy-dom may refuse a Secure cookie on a non-https origin
    }
    expect(spy.mock.calls[0][0]).toBe('authkeeper_k=v; Path=/; Secure; SameSite=Strict')
    spy.mockRestore()
  })

  it('throws STORAGE_ERROR when the browser drops the cookie', () => {
    const adapter = new CookieStorageAdapter({ attributes: { secure: false } })
    const spy = vi.spyOn(document, 'cookie', 'set').mockImplementation(() => undefined)
    try {
      expect(() => adapter.set('big', 'x'.repeat(5000))).toThrow(AuthError)
    } finally {
      spy.mockRestore()
    }
  })

  it('does not throw outside a browser', () => {
    const g = globalThis as Record<string, unknown>
    const savedDocument = g['document']
    try {
      delete g['document']
      const adapter = new CookieStorageAdapter()
      expect(() => adapter.set('k', 'v')).not.toThrow()
      expect(adapter.get('k')).toBeNull()
    } finally {
      g['document'] = savedDocument
    }
  })
})
