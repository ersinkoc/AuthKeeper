/**
 * Regression tests for bugs present in 1.6.1; each one failed before the fix
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { createAuthKeeper, CookieStorageAdapter, AuthError } from '../../src'
import type { KernelOptions } from '../../src'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const refreshed = () =>
  vi.fn(async () => ({ accessToken: 'fresh', refreshToken: 'r2', expiresIn: 3600 }))

async function refreshesBeforeExpiry(
  options: Partial<KernelOptions>,
  configure?: Partial<KernelOptions>,
) {
  vi.useFakeTimers()
  const refreshFn = refreshed()
  const auth = await createAuthKeeper({ refreshToken: refreshFn, ...options })
  if (configure) auth.configure(configure)
  auth.setTokens({ accessToken: 'a', refreshToken: 'r', expiresIn: 120 })
  await vi.advanceTimersByTimeAsync(119_000)
  const result = { calls: refreshFn.mock.calls.length, token: auth.getAccessToken() }
  auth.destroy()
  return result
}

describe('options passed as undefined keep their defaults', () => {
  it('autoRefresh: undefined still refreshes before expiry', async () => {
    expect(await refreshesBeforeExpiry({ autoRefresh: undefined })).toEqual({
      calls: 1,
      token: 'fresh',
    })
  })

  it('configure({ autoRefresh: undefined }) leaves auto-refresh on', async () => {
    expect(await refreshesBeforeExpiry({}, { autoRefresh: undefined })).toEqual({
      calls: 1,
      token: 'fresh',
    })
  })

  it('autoRefresh: false still turns auto-refresh off', async () => {
    expect(await refreshesBeforeExpiry({ autoRefresh: false })).toEqual({ calls: 0, token: 'a' })
  })

  it('getOptions() reports the defaults for undefined options', async () => {
    const auth = await createAuthKeeper({
      refreshToken: refreshed(),
      autoRefresh: undefined,
      refreshThreshold: undefined,
    })
    expect(auth.getOptions()).toMatchObject({ autoRefresh: true, refreshThreshold: 60 })
    auth.destroy()
  })
})

describe('CookieStorageAdapter attributes passed as undefined', () => {
  function written(attributes: ConstructorParameters<typeof CookieStorageAdapter>[0]): string {
    let last = ''
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      get: () => 'authkeeper_tokens=v',
      set: (value: string) => {
        last = value
      },
    })
    try {
      new CookieStorageAdapter(attributes).set('tokens', 'v')
    } finally {
      delete (document as unknown as Record<string, unknown>).cookie
    }
    return last
  }

  it('keep the Path=/, Secure and SameSite=Strict defaults', () => {
    expect(
      written({ attributes: { path: undefined, secure: undefined, sameSite: undefined } }),
    ).toBe('authkeeper_tokens=v; Path=/; Secure; SameSite=Strict')
  })

  it('explicit values still replace the defaults', () => {
    expect(written({ attributes: { secure: false, sameSite: 'lax', path: '/app' } })).toBe(
      'authkeeper_tokens=v; Path=/app; SameSite=Lax',
    )
  })
})

describe('non-finite refreshThreshold', () => {
  it('is rejected at creation instead of refreshing in a tight loop', async () => {
    for (const refreshThreshold of [Number.NaN, Infinity, -Infinity]) {
      await expect(
        createAuthKeeper({ refreshToken: refreshed(), refreshThreshold }),
      ).rejects.toThrow(AuthError)
    }
  })

  it('is rejected by configure() and the previous threshold stays in effect', async () => {
    vi.useFakeTimers()
    const refreshFn = refreshed()
    const auth = await createAuthKeeper({ refreshToken: refreshFn })
    expect(() => auth.configure({ refreshThreshold: Number.NaN })).toThrow(
      'refreshThreshold must be a finite number of seconds, got NaN',
    )
    auth.setTokens({ accessToken: 'a', refreshToken: 'r', expiresIn: 3600 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(refreshFn).not.toHaveBeenCalled()
    auth.destroy()
  })

  it('0 is still accepted (refresh at expiry)', async () => {
    const auth = await createAuthKeeper({ refreshToken: refreshed(), refreshThreshold: 0 })
    expect(auth.getOptions().refreshThreshold).toBe(0)
    auth.destroy()
  })
})
