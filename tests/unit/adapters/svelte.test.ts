import { get, derived } from 'svelte/store'
import { vi } from 'vitest'
import { createAuthKeeper } from '../../../src/factory'
import { createAuthStore } from '../../../src/adapters/svelte'
import type { AuthState } from '../../../src/adapters/auth-source'
import type { AuthKeeper } from '../../../src/types'
import { createTestToken } from '../../fixtures/test-tokens'

describe('Svelte adapter', () => {
  let auth: AuthKeeper

  beforeEach(async () => {
    vi.useFakeTimers()
    auth = await createAuthKeeper({
      autoRefresh: false,
      refreshToken: async () => ({
        accessToken: createTestToken({ sub: 'refreshed' }),
        refreshToken: 'r2',
      }),
    })
  })
  afterEach(() => {
    auth.destroy()
    vi.useRealTimers()
  })

  it('is a readable store that follows login, refresh and logout', async () => {
    const store = createAuthStore(auth)
    expect(get(store).isAuthenticated).toBe(false)

    const values: AuthState[] = []
    const unsubscribe = store.subscribe((value) => values.push(value))
    store.setTokens({ accessToken: createTestToken({ sub: 'ann' }), refreshToken: 'r1' })
    await vi.advanceTimersByTimeAsync(0)
    await store.refresh()
    await vi.advanceTimersByTimeAsync(0)
    store.logout()
    await vi.advanceTimersByTimeAsync(0)
    unsubscribe()

    expect(values.map((v) => (v.isAuthenticated ? String(v.user?.sub) : 'out'))).toEqual([
      'out',
      'ann',
      'refreshed',
      'out',
    ])
  })

  it('works with derived(), skips no-op events and listens only while subscribed', async () => {
    const store = createAuthStore(auth)
    const on = vi.spyOn(auth, 'on')
    const name = derived(store, ($auth) => ($auth.isAuthenticated ? 'in' : 'out'))
    const a = vi.fn()
    const b = vi.fn()
    const offA = name.subscribe(a)
    const offB = store.subscribe(b)
    const listening = on.mock.calls.length

    auth.emit({ type: 'logout', reason: 'manual', timestamp: 0 }) // nothing changes
    await vi.advanceTimersByTimeAsync(0)
    expect(b).toHaveBeenCalledTimes(1)

    offA()
    offB()
    offB() // idempotent
    auth.setTokens({ accessToken: 'opaque' })
    await vi.advanceTimersByTimeAsync(0)
    expect(b).toHaveBeenCalledTimes(1)

    // Subscribing again picks up the current state
    const c = vi.fn()
    const offC = store.subscribe(c)
    expect(c).toHaveBeenLastCalledWith(expect.objectContaining({ isAuthenticated: true }))
    expect(on.mock.calls.length).toBe(listening * 2)
    offC()
  })
})
