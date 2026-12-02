import { vi } from 'vitest'
import { createAuthKeeper } from '../../../src/factory'
import { createAuthSource, SIGNED_OUT_STATE } from '../../../src/adapters/auth-source'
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
})
