/**
 * `syncTabs` and `logout({ allTabs })`: AuthKeeper instances sharing one
 * localStorage behave like the tabs of one app (fake BroadcastChannel and Web
 * Locks; tests/browser/tabs.browser.ts runs the same in real tabs).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AuthKeeperKernel,
  createAuthKeeper,
  createTokenStorePlugin,
  createRefreshEnginePlugin,
  type AuthEvent,
  type AuthKeeper,
  type KernelOptions,
  type TokenSet,
} from '../../src'
import { REMOTE_SESSION_WAIT } from '../../src/kernel/kernel'
import {
  FakeBroadcastChannel,
  FakeLockManager,
  stubSyncGlobals,
  unstubSyncGlobals,
} from '../fakes/tab-sync'

/** An auth server with rotating refresh tokens: each refresh token works once */
function authServer(latency = 0) {
  let serial = 0
  let valid: string | null = null
  const calls: { refreshToken: string; ok: boolean }[] = []
  const issue = (ttl = 3600): TokenSet => {
    serial++
    valid = `refresh-${serial}`
    return { accessToken: `access-${serial}`, refreshToken: valid, expiresIn: ttl }
  }
  const refresh = vi.fn(async (refreshToken: string): Promise<TokenSet> => {
    if (latency) await new Promise((resolve) => setTimeout(resolve, latency))
    const ok = refreshToken === valid
    calls.push({ refreshToken, ok })
    if (!ok) throw new Error('401 invalid refresh token')
    return issue()
  })
  return { issue, refresh, calls }
}

const instances: AuthKeeper[] = []

async function tab(
  refreshToken: KernelOptions['refreshToken'],
  options: Partial<KernelOptions> = {},
): Promise<AuthKeeper> {
  const auth = await createAuthKeeper({
    storage: 'localStorage',
    syncTabs: true,
    autoRefresh: false,
    refreshToken,
    ...options,
  })
  instances.push(auth)
  return auth
}

function record(auth: AuthKeeper): AuthEvent[] {
  const events: AuthEvent[] = []
  for (const type of ['login', 'logout', 'refresh', 'tab-sync', 'error'] as const) {
    auth.on(type, (event) => events.push(event))
  }
  return events
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

let locks: FakeLockManager

beforeEach(() => {
  locks = new FakeLockManager()
  stubSyncGlobals({ locks })
})

afterEach(() => {
  instances.splice(0).forEach((auth) => auth.destroy())
  unstubSyncGlobals()
  vi.useRealTimers()
  localStorage.clear()
  sessionStorage.clear()
})

describe('enabling sync', () => {
  it('is active with storage shared by the tabs, and reported by getOptions()', async () => {
    const server = authServer()
    expect((await tab(server.refresh)).getOptions().syncTabs).toBe(true)
    expect((await tab(server.refresh, { storage: 'cookie' })).getOptions().syncTabs).toBe(true)
    const custom = { get: () => null, set() {}, remove() {}, clear() {} }
    expect((await tab(server.refresh, { storage: custom })).getOptions().syncTabs).toBe(true)

    for (const storage of ['memory', 'sessionStorage'] as const) {
      expect((await tab(server.refresh, { storage })).getOptions().syncTabs).toBe(false)
    }
    expect((await tab(server.refresh, { syncTabs: false })).getOptions().syncTabs).toBe(false)
    expect((await tab(server.refresh, { syncTabs: undefined })).getOptions().syncTabs).toBe(false)
  })

  it('is a no-op without BroadcastChannel unless the tokens are in localStorage', async () => {
    stubSyncGlobals({ channel: false, locks })
    const server = authServer()
    expect((await tab(server.refresh)).getOptions().syncTabs).toBe(true)
    expect((await tab(server.refresh, { storage: 'cookie' })).getOptions().syncTabs).toBe(false)
  })

  it('configure({ syncTabs }) starts and stops it', async () => {
    const server = authServer()
    const auth = await tab(server.refresh, { syncTabs: false })
    expect(FakeBroadcastChannel.channels.size).toBe(0)

    auth.configure({ syncTabs: true })
    expect(auth.getOptions().syncTabs).toBe(true)
    auth.configure({ syncTabs: true })
    auth.configure({ refreshThreshold: 30 }) // other options leave it alone
    expect(FakeBroadcastChannel.channels.size).toBe(1)

    auth.configure({ syncTabs: false })
    expect(auth.getOptions().syncTabs).toBe(false)
    expect(FakeBroadcastChannel.channels.size).toBe(0)
  })

  it('needs a token store that supports it (a bare kernel stays local)', async () => {
    const bare = new AuthKeeperKernel({ refreshToken: vi.fn(), syncTabs: true })
    await bare.init()
    expect(bare.getOptions().syncTabs).toBe(false)

    // A custom token store without the sync hooks
    const custom = new AuthKeeperKernel({ refreshToken: vi.fn(), syncTabs: true })
    await custom.register({
      name: 'token-store',
      version: '1.0.0',
      type: 'core',
      install: () => ({ get: () => null, getStorage: () => null }),
    })
    await custom.init()
    expect(custom.getOptions().syncTabs).toBe(false)

    // configure() before init() takes effect at init()
    const early = new AuthKeeperKernel({ refreshToken: vi.fn() })
    await early.register(createTokenStorePlugin({ storage: localStorageAdapter() }))
    early.configure({ syncTabs: true })
    expect(early.getOptions().syncTabs).toBe(false)
    await early.init()
    expect(early.getOptions().syncTabs).toBe(true)
    early.destroy()
  })
})

function localStorageAdapter() {
  return {
    get: (key: string) => localStorage.getItem(`k:${key}`),
    set: (key: string, value: string) => localStorage.setItem(`k:${key}`, value),
    remove: (key: string) => localStorage.removeItem(`k:${key}`),
    clear: () => localStorage.clear(),
  }
}

describe('propagation', () => {
  it('a login reaches the other tabs as a remote login, without writing the storage again', async () => {
    const server = authServer()
    const a = await tab(server.refresh)
    const b = await tab(server.refresh)
    const eventsA = record(a)
    const eventsB = record(b)

    const tokens = server.issue()
    a.setTokens(tokens)
    const persisted = localStorage.getItem('authkeeper:tokens')
    const setItem = vi.spyOn(localStorage, 'setItem')
    await settle()

    expect(b.getAccessToken()).toBe('access-1')
    expect(b.getRefreshToken()).toBe('refresh-1')
    expect(b.getExpiresAt()).toEqual(a.getExpiresAt())
    expect(b.isAuthenticated()).toBe(true)
    expect(eventsB).toEqual([
      {
        type: 'login',
        tokens: {
          accessToken: 'access-1',
          refreshToken: 'refresh-1',
          tokenType: 'Bearer',
          expiresAt: a.getExpiresAt()!.getTime() / 1000,
        },
        timestamp: expect.any(Number),
        remote: true,
        sourceTabId: expect.any(String),
      },
      {
        type: 'tab-sync',
        action: 'login',
        sourceTabId: expect.any(String),
        timestamp: expect.any(Number),
      },
    ])
    // The local login is not marked remote, and is not echoed back
    expect(eventsA).toEqual([{ type: 'login', tokens, timestamp: expect.any(Number) }])
    expect(setItem).not.toHaveBeenCalled()
    expect(localStorage.getItem('authkeeper:tokens')).toBe(persisted)
    setItem.mockRestore()
  })

  it('a refresh reaches the other tabs as a remote refresh and reschedules their auto-refresh', async () => {
    const server = authServer()
    const a = await tab(server.refresh)
    const b = await tab(server.refresh, { autoRefresh: true })
    a.setTokens(server.issue())
    await settle()
    const eventsB = record(b)
    const before = b.getExpiresAt()

    await a.refresh()
    await settle()
    expect(b.getAccessToken()).toBe('access-2')
    expect(eventsB).toEqual([
      expect.objectContaining({
        type: 'refresh',
        tokens: expect.objectContaining({ accessToken: 'access-2', refreshToken: 'refresh-2' }),
        previousExpiresAt: before,
        newExpiresAt: b.getExpiresAt(),
        remote: true,
      }),
      expect.objectContaining({ type: 'tab-sync', action: 'refresh' }),
    ])
    expect(server.refresh).toHaveBeenCalledTimes(1)
  })

  it('keeps adopting a long run of refreshes from another tab', async () => {
    const server = authServer()
    const a = await tab(server.refresh)
    const b = await tab(server.refresh)
    a.setTokens(server.issue())
    await settle()
    for (let i = 0; i < 20; i++) {
      await a.refresh()
      await settle()
    }
    expect(b.getRefreshToken()).toBe('refresh-21')
    await expect(b.refresh()).resolves.toMatchObject({ refreshToken: 'refresh-22' })
    expect(server.calls.every((call) => call.ok)).toBe(true)
  })

  it('tokens without refresh token or expiry are synced as they are', async () => {
    const a = await tab(vi.fn())
    const b = await tab(vi.fn())
    const events = record(b)
    a.setTokens({ accessToken: 'opaque' })
    await settle()
    expect(b.getAccessToken()).toBe('opaque')
    expect(b.getRefreshToken()).toBeNull()
    expect(b.getExpiresAt()).toBeNull()
    expect(events[0]).toMatchObject({
      type: 'login',
      tokens: { accessToken: 'opaque', tokenType: 'Bearer' },
    })
    expect((events[0] as { tokens: TokenSet }).tokens).not.toHaveProperty('refreshToken')
    expect((events[0] as { tokens: TokenSet }).tokens).not.toHaveProperty('expiresAt')
  })

  it('an expired session from another tab is adopted but not scheduled for refresh', async () => {
    const a = await tab(vi.fn())
    const b = await tab(vi.fn(), { autoRefresh: true })
    a.setTokens({ accessToken: 'old', refreshToken: 'r', expiresIn: 0 })
    await settle()
    expect(b.getAccessToken()).toBe('old')
    expect(b.isExpired()).toBe(true)
  })

  it('a session this tab already has is not adopted again', async () => {
    const server = authServer()
    const a = await tab(server.refresh)
    const tokens = server.issue()
    a.setTokens(tokens)
    // A tab opened later restores the same session from storage
    const b = await tab(server.refresh)
    const events = record(b)
    a.setTokens(tokens)
    await settle()
    expect(events).toEqual([])
  })

  it('plain logout() signs out this tab only', async () => {
    const server = authServer()
    const a = await tab(server.refresh)
    const b = await tab(server.refresh)
    a.setTokens(server.issue())
    await settle()
    const eventsB = record(b)

    a.logout()
    await settle()
    expect(a.isAuthenticated()).toBe(false)
    expect(b.isAuthenticated()).toBe(true)
    expect(eventsB).toEqual([])
  })

  it('logout({ allTabs: true }) signs out every tab', async () => {
    const server = authServer()
    const a = await tab(server.refresh)
    const b = await tab(server.refresh, { autoRefresh: true })
    const c = await tab(server.refresh)
    a.setTokens(server.issue())
    await settle()
    c.logout() // already signed out locally
    await settle()
    const eventsA = record(a)
    const eventsB = record(b)
    const eventsC = record(c)

    a.logout({ allTabs: true })
    await settle()
    expect(b.isAuthenticated()).toBe(false)
    expect(b.getAccessToken()).toBeNull()
    expect(eventsA).toEqual([{ type: 'logout', reason: 'manual', timestamp: expect.any(Number) }])
    expect(eventsB).toEqual([
      {
        type: 'logout',
        reason: 'tab-sync',
        timestamp: expect.any(Number),
        remote: true,
        sourceTabId: expect.any(String),
      },
      expect.objectContaining({ type: 'tab-sync', action: 'logout' }),
    ])
    // Nothing to sign out of: no events
    expect(eventsC).toEqual([])
    expect(localStorage.getItem('authkeeper:tokens')).toBeNull()
  })

  it('a tab signed out locally ignores refreshes of the old session but adopts a new login', async () => {
    const server = authServer()
    const a = await tab(server.refresh)
    const b = await tab(server.refresh)
    a.setTokens(server.issue())
    await settle()

    b.logout()
    await a.refresh()
    await settle()
    expect(b.getAccessToken()).toBeNull()

    a.setTokens(server.issue())
    await settle()
    expect(b.getAccessToken()).toBe('access-3')
  })

  it('logout({ allTabs: true }) without sync signs out this tab only', async () => {
    const server = authServer()
    const a = await tab(server.refresh, { syncTabs: false })
    a.setTokens(server.issue())
    a.logout({ allTabs: true })
    expect(a.isAuthenticated()).toBe(false)
    expect(FakeBroadcastChannel.posted).toEqual([])
  })
})

describe('one refresh across tabs', () => {
  it('concurrent refreshes in two tabs make one request; both get its result', async () => {
    const server = authServer(20)
    const a = await tab(server.refresh)
    const b = await tab(server.refresh)
    a.setTokens(server.issue())
    await settle()

    const [fromA, fromB] = await Promise.all([a.refresh(), b.refresh()])
    expect(server.calls).toEqual([{ refreshToken: 'refresh-1', ok: true }])
    expect(fromA).toMatchObject({ accessToken: 'access-2', refreshToken: 'refresh-2' })
    expect(fromB).toMatchObject({ accessToken: 'access-2', refreshToken: 'refresh-2' })
    expect(b.getRefreshToken()).toBe('refresh-2')
    expect(locks.held.size).toBe(0)
  })

  it('a later refresh in the other tab uses the rotated refresh token', async () => {
    const server = authServer()
    const a = await tab(server.refresh)
    const b = await tab(server.refresh)
    a.setTokens(server.issue())
    await settle()

    await a.refresh()
    await settle()
    await expect(b.refresh()).resolves.toMatchObject({ refreshToken: 'refresh-3' })
    expect(server.calls.every((call) => call.ok)).toBe(true)
    await settle()
    expect(a.getRefreshToken()).toBe('refresh-3')
  })

  it('waits for a session the storage already holds but whose message is late', async () => {
    const server = authServer()
    const a = await tab(server.refresh)
    const b = await tab(server.refresh)
    a.setTokens(server.issue())
    await settle()

    FakeBroadcastChannel.delay = 200
    await a.refresh()
    // b's refresh gets the lock before a's message: the storage shows a newer session
    const fromB = await b.refresh()
    expect(fromB).toMatchObject({ refreshToken: 'refresh-2' })
    expect(server.calls).toHaveLength(1)
  })

  it('a message later than REMOTE_SESSION_WAIT: the rejected refresh still ends with the other tab’s result', async () => {
    vi.useFakeTimers()
    const server = authServer()
    const a = await tab(server.refresh)
    const b = await tab(server.refresh)
    const errors = record(b)
    a.setTokens(server.issue())
    await vi.advanceTimersByTimeAsync(10)

    FakeBroadcastChannel.delay = REMOTE_SESSION_WAIT + 500
    const fromA = a.refresh()
    await vi.advanceTimersByTimeAsync(10)
    await fromA
    const fromB = b.refresh()
    // waits REMOTE_SESSION_WAIT, refreshes with the rotated-out token (rejected),
    // and while backing off before a retry, the message arrives
    await vi.advanceTimersByTimeAsync(REMOTE_SESSION_WAIT + 1000)
    await expect(fromB).resolves.toMatchObject({ refreshToken: 'refresh-2' })
    expect(server.calls).toEqual([
      { refreshToken: 'refresh-1', ok: true },
      { refreshToken: 'refresh-1', ok: false },
    ])
    expect(errors.filter((event) => event.type === 'error')).toEqual([])
  })

  it('a refresh rejected because another tab signed in meanwhile returns the new session', async () => {
    const server = authServer()
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const a = await tab(server.refresh)
    const b = await tab(async (refreshToken) => {
      await gate
      return server.refresh(refreshToken)
    })
    a.setTokens(server.issue())
    await settle()

    const fromB = b.refresh()
    await settle()
    // A new login in a (needs no lock) makes the server reject refresh-1
    a.setTokens(server.issue())
    await settle()
    release()
    await expect(fromB).resolves.toMatchObject({ accessToken: 'access-2' })
    expect(server.calls).toEqual([{ refreshToken: 'refresh-1', ok: false }])
  })

  it('a refresh whose session another tab replaced while in flight returns the new session', async () => {
    const server = authServer()
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const a = await tab(server.refresh)
    const b = await tab(async (refreshToken) => {
      await gate
      return { accessToken: `late-${refreshToken}`, refreshToken: 'late', expiresIn: 60 }
    })
    a.setTokens(server.issue())
    await settle()

    const fromB = b.refresh()
    await settle()
    a.setTokens(server.issue()) // a new login in a (needs no lock)
    await settle()
    release()
    await expect(fromB).resolves.toMatchObject({ accessToken: 'access-2' })
    expect(b.getAccessToken()).toBe('access-2')
  })

  it('a refresh in flight when another tab signs every tab out is discarded', async () => {
    const server = authServer()
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const a = await tab(server.refresh)
    const b = await tab(async (refreshToken) => {
      await gate
      return server.refresh(refreshToken)
    })
    a.setTokens(server.issue())
    await settle()

    const fromB = b.refresh()
    await settle()
    a.logout({ allTabs: true })
    await settle()
    release()
    await expect(fromB).rejects.toMatchObject({ context: { superseded: true } })
    expect(b.getAccessToken()).toBeNull()
    expect(localStorage.getItem('authkeeper:tokens')).toBeNull()
  })

  it('a session changed locally while waiting for the lock is not refreshed', async () => {
    const server = authServer(20)
    const a = await tab(server.refresh)
    const b = await tab(server.refresh)
    a.setTokens(server.issue())
    await settle()

    const fromA = a.refresh()
    const fromB = b.refresh()
    b.logout()
    await expect(fromA).resolves.toMatchObject({ refreshToken: 'refresh-2' })
    await expect(fromB).rejects.toMatchObject({
      code: 'REFRESH_FAILED',
      context: { superseded: true },
    })
    expect(server.calls).toHaveLength(1)
  })

  it('without a refresh token there is nothing to coordinate', async () => {
    const a = await tab(vi.fn())
    a.setTokens({ accessToken: 'no-refresh' })
    await expect(a.refresh()).rejects.toMatchObject({ code: 'REFRESH_TOKEN_MISSING' })
    expect(locks.requests).toBe(0)
  })

  it('a newer stored session that is not this one’s successor: refreshes itself after the wait', async () => {
    vi.useFakeTimers()
    const server = authServer()
    const a = await tab(server.refresh)
    a.setTokens(server.issue())
    // Another app instance wrote the storage directly, without a message
    const stored = JSON.parse(localStorage.getItem('authkeeper:tokens')!) as { setAt: number }
    localStorage.setItem(
      'authkeeper:tokens',
      JSON.stringify({ ...stored, refreshToken: 'elsewhere', setAt: stored.setAt + 1 }),
    )
    const result = a.refresh()
    await vi.advanceTimersByTimeAsync(REMOTE_SESSION_WAIT)
    await expect(result).resolves.toMatchObject({ refreshToken: 'refresh-2' })
  })
})

describe('destroy()', () => {
  it('closes the channel, stops adopting, and gives up a refresh waiting for the lock', async () => {
    const server = authServer(20)
    const a = await tab(server.refresh)
    const b = await tab(server.refresh)
    a.setTokens(server.issue())
    await settle()
    const eventsB = record(b)

    const fromA = a.refresh()
    const fromB = b.refresh()
    b.destroy()
    expect(FakeBroadcastChannel.channels.size).toBe(1)
    await expect(fromB).rejects.toMatchObject({ context: { superseded: true } })
    await fromA
    await settle()
    expect(eventsB).toEqual([])
    expect(server.calls).toHaveLength(1)
  })

  it('ends a wait for a late message', async () => {
    const server = authServer()
    const a = await tab(server.refresh)
    const b = await tab(server.refresh)
    a.setTokens(server.issue())
    await settle()
    FakeBroadcastChannel.delay = 5000
    await a.refresh()
    const fromB = b.refresh()
    await settle()
    b.destroy()
    await expect(fromB).rejects.toMatchObject({ context: { superseded: true } })
  })
})

describe('refresh engine without the kernel', () => {
  it('works without a coordinator (setCoordinator(null))', async () => {
    const engine = createRefreshEnginePlugin({ refreshFn: async () => ({ accessToken: 'x' }) })
    const kernel = new AuthKeeperKernel({ refreshToken: vi.fn() })
    await kernel.register(createTokenStorePlugin())
    await kernel.register(engine)
    kernel.setTokens({ accessToken: 'a', refreshToken: 'r' })
    await expect(kernel.refresh()).resolves.toEqual({ accessToken: 'x' })
    kernel.destroy()
  })
})
