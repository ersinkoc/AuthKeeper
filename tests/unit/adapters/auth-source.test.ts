import { vi } from 'vitest'
import { createAuthKeeper } from '../../../src/factory'
import {
  createAuthSource,
  NO_CLAIMS,
  NO_TOKEN_STATE,
  readClaim,
  SIGNED_OUT_STATE,
} from '../../../src/adapters/auth-source'
import { AuthError } from '../../../src/types'
import { createTestToken } from '../../fixtures/test-tokens'

const jwt = (sub: string) => createTestToken({ sub })

async function setup() {
  const auth = await createAuthKeeper({ autoRefresh: false, refreshToken: vi.fn() })
  return { auth, source: createAuthSource(auth) }
}

describe('createAuthSource', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('returns the same snapshot until something changes', async () => {
    const { auth, source } = await setup()
    const first = source.getState()
    expect(first).toEqual(SIGNED_OUT_STATE)
    expect(source.getState()).toBe(first)

    auth.setTokens({ accessToken: jwt('u1'), expiresIn: 60 })
    const second = source.getState()
    expect(second).not.toBe(first)
    expect(second).toMatchObject({ isAuthenticated: true, user: { sub: 'u1' } })
    expect(source.getState()).toBe(second)
  })

  it('decodes the user only for JWTs and keeps it while the token is unchanged', async () => {
    const { auth, source } = await setup()
    auth.setTokens({ accessToken: 'opaque' })
    expect(source.getState().user).toBeNull()

    const token = jwt('u2')
    auth.setTokens({ accessToken: token, expiresIn: 60 })
    const { user } = source.getState()
    const decode = vi.spyOn(auth, 'decode')
    auth.setTokens({ accessToken: token, expiresIn: 120 }) // same token, new expiry
    expect(source.getState().user).toBe(user)
    expect(decode).not.toHaveBeenCalled()
  })

  it('notifies on login / refresh / logout / error and tracks the last error', async () => {
    vi.useFakeTimers()
    const refreshToken = vi.fn(async () => ({ accessToken: jwt('r'), refreshToken: 'r2' }))
    const auth = await createAuthKeeper({ autoRefresh: false, refreshToken })
    const source = createAuthSource(auth)
    const listener = vi.fn()
    const stop = source.subscribe(listener)

    auth.setTokens({ accessToken: jwt('a'), refreshToken: 'r1' })
    await vi.advanceTimersByTimeAsync(0)
    expect(listener).toHaveBeenCalledTimes(1)

    auth.emit({
      type: 'error',
      error: new AuthError('NETWORK_ERROR', 'boom'),
      context: 'network',
      timestamp: 0,
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(source.getState().error?.message).toBe('boom')

    await auth.refresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(source.getState().error).toBeNull()
    expect(source.getState().user).toMatchObject({ sub: 'r' })

    auth.logout()
    await vi.advanceTimersByTimeAsync(0)
    expect(listener).toHaveBeenCalledTimes(4)
    expect(source.getState().isAuthenticated).toBe(false)

    stop()
    auth.setTokens({ accessToken: 'x' })
    await vi.advanceTimersByTimeAsync(0)
    expect(listener).toHaveBeenCalledTimes(4)
  })

  it('wakes up when the access token expires, also beyond the setTimeout limit', async () => {
    vi.useFakeTimers()
    const { auth, source } = await setup()
    const listener = vi.fn()
    auth.setTokens({ accessToken: 'opaque', expiresIn: 30 * 24 * 3600 }) // 30 days
    const stop = source.subscribe(listener)

    await vi.advanceTimersByTimeAsync(2_147_483_647) // first ~24.8-day chunk
    expect(listener).toHaveBeenCalledTimes(1)
    expect(source.getState().isAuthenticated).toBe(true)

    await vi.advanceTimersByTimeAsync(30 * 24 * 3600 * 1000)
    expect(listener).toHaveBeenCalledTimes(2)
    expect(source.getState().isAuthenticated).toBe(false)
    expect(vi.getTimerCount()).toBe(0) // expired: nothing left to wait for

    stop()
  })

  it('unsubscribing clears the expiry timer', async () => {
    vi.useFakeTimers()
    const { auth, source } = await setup()
    auth.setTokens({ accessToken: 'opaque', expiresIn: 60 })
    const stop = source.subscribe(vi.fn())
    expect(vi.getTimerCount()).toBe(1)
    // A new login replaces the pending expiry wake-up
    auth.setTokens({ accessToken: 'opaque2', expiresIn: 120 })
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(1)
    stop()
    expect(vi.getTimerCount()).toBe(0)
    stop() // idempotent
  })

  it('getTokenState() keeps its snapshot until a token or the expiry changes', async () => {
    vi.useFakeTimers()
    const { auth, source } = await setup()
    const empty = source.getTokenState()
    expect(empty).toEqual(NO_TOKEN_STATE)
    expect(source.getTokenState()).toBe(empty)

    auth.setTokens({ accessToken: 'a1', refreshToken: 'r1', expiresIn: 60 })
    const first = source.getTokenState()
    expect(first).toMatchObject({ accessToken: 'a1', refreshToken: 'r1', isExpired: false })
    auth.emit({ type: 'error', error: new Error('x') as never, context: 'network', timestamp: 0 })
    await vi.advanceTimersByTimeAsync(0)
    expect(source.getTokenState()).toBe(first)

    auth.setTokens({ accessToken: 'a1', refreshToken: 'r2', expiresIn: 60 }) // new refresh token
    const second = source.getTokenState()
    expect(second).not.toBe(first)
    expect(second.refreshToken).toBe('r2')

    vi.advanceTimersByTime(60_000)
    expect(source.getTokenState()).toMatchObject({ accessToken: 'a1', isExpired: true })
    auth.destroy()
  })

  it('readClaim() reads one claim of a payload', () => {
    expect(readClaim(null, 'sub')).toBeUndefined()
    expect(readClaim({ sub: 'u' }, 'sub')).toBe('u')
    expect(NO_CLAIMS).toEqual({})
  })
})
