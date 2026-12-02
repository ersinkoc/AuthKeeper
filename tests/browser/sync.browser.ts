/**
 * `syncTabs` and `logout({ allTabs })` in real tabs (Chromium pages of one
 * browser context): logins, refreshes and logouts reaching the other tab,
 * one refresh across tabs against the local auth server's rotating refresh
 * tokens, the fallback without BroadcastChannel (storage events) and Web
 * Locks (localStorage lease), and destroy() cleanup.
 * Run with `npm run test:browser`.
 */
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { AuthKeeper } from '../../src'
import { commands, create, destroyAll, login, refresher, stats, uniqueKey } from './harness'

const openTabs: string[] = []

afterEach(async () => {
  destroyAll()
  for (const id of openTabs.splice(0)) await commands.closeTab(id)
  vi.unstubAllGlobals()
  delete (navigator as unknown as Record<string, unknown>)['locks']
  localStorage.clear()
})

interface TabOptions {
  /** Query of the refresh request (e.g. `&delay=300`) */
  query?: string
  /** Run without BroadcastChannel and Web Locks */
  fallback?: boolean
  autoRefresh?: boolean
}

/**
 * A second tab with a syncing AuthKeeper instance as `window.auth`; its events
 * are recorded in `window.events`, its BroadcastChannels in `window.channels`
 */
async function syncTab(key: string, options: TabOptions = {}): Promise<string> {
  const id = await commands.openTab()
  openTabs.push(id)
  await commands.tabRun(
    id,
    `
    window.channels = []
    if (${options.fallback === true}) {
      window.BroadcastChannel = undefined
      Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true })
    } else {
      const Native = window.BroadcastChannel
      window.BroadcastChannel = class extends Native {
        constructor(name) {
          super(name)
          this.isClosed = false
          channels.push(this)
        }
        close() {
          this.isClosed = true
          super.close()
        }
      }
    }
    window.auth = await AK.createAuthKeeper({
      storage: 'localStorage',
      syncTabs: true,
      autoRefresh: ${options.autoRefresh === true},
      refreshToken: async (refreshToken) => {
        const response = await fetch('/__test/auth/refresh?key=${key}${options.query ?? ''}', {
          method: 'POST',
          body: JSON.stringify({ refreshToken }),
        })
        if (!response.ok) throw new Error('refresh failed: ' + response.status)
        return response.json()
      },
    })
    window.events = []
    for (const type of ['login', 'refresh', 'logout', 'tab-sync', 'error']) {
      auth.on(type, (event) =>
        events.push({
          type: event.type,
          remote: event.remote === true,
          ...(event.reason ? { reason: event.reason } : {}),
          ...(event.action ? { action: event.action } : {}),
          ...(event.error ? { code: event.error.code } : {}),
        }),
      )
    }
    `,
  )
  return id
}

interface TabState {
  authenticated: boolean
  accessToken: string | null
  refreshToken: string | null
}

const tabState = (id: string) =>
  commands.tabRun<TabState>(
    id,
    `return {
      authenticated: auth.isAuthenticated(),
      accessToken: auth.getAccessToken(),
      refreshToken: auth.getRefreshToken(),
    }`,
  )

const tabEvents = (id: string) => commands.tabRun<Record<string, unknown>[]>(id, 'return events')

const stateOf = (auth: AuthKeeper): TabState => ({
  authenticated: auth.isAuthenticated(),
  accessToken: auth.getAccessToken(),
  refreshToken: auth.getRefreshToken(),
})

function disableChannelAndLocks(): void {
  vi.stubGlobal('BroadcastChannel', undefined)
  Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true })
}

function mainTab(key: string, query = ''): Promise<AuthKeeper> {
  return create({
    storage: 'localStorage',
    syncTabs: true,
    autoRefresh: false,
    refreshToken: refresher(key, query),
  })
}

for (const transport of ['BroadcastChannel and Web Locks', 'storage events and lease'] as const) {
  const fallback = transport === 'storage events and lease'

  describe(`syncTabs over ${transport}`, () => {
    const setup = async (key: string, query = '', tabOptions: TabOptions = {}) => {
      if (fallback) disableChannelAndLocks()
      const tab = await syncTab(key, { fallback, query, ...tabOptions })
      const auth = await mainTab(key, query)
      expect(auth.getOptions().syncTabs).toBe(true)
      expect(await commands.tabRun(tab, 'return auth.getOptions().syncTabs')).toBe(true)
      // The transport under test is the one in use
      const expected = fallback ? 'undefined' : 'function'
      expect(typeof globalThis.BroadcastChannel).toBe(expected)
      expect(await commands.tabRun(tab, 'return typeof BroadcastChannel')).toBe(expected)
      return { auth, tab }
    }

    test('a login in one tab signs the other in (a remote login event)', async () => {
      const key = uniqueKey('sync-login')
      const { auth, tab } = await setup(key)
      auth.setTokens(await login(key))

      await expect.poll(() => tabState(tab)).toEqual(stateOf(auth))
      expect(stateOf(auth).authenticated).toBe(true)
      await expect
        .poll(() => tabEvents(tab))
        .toEqual([
          { type: 'login', remote: true },
          { type: 'tab-sync', remote: false, action: 'login' },
        ])
    })

    test('a refresh in one tab reaches the other (a remote refresh event)', async () => {
      const key = uniqueKey('sync-refresh')
      const { auth, tab } = await setup(key)
      auth.setTokens(await login(key))
      await expect.poll(() => tabState(tab)).toEqual(stateOf(auth))

      await auth.refresh()
      await expect.poll(() => tabState(tab)).toEqual(stateOf(auth))
      expect(auth.getRefreshToken()).toBe(`refresh-${key}-2`)
      await expect.poll(() => tabEvents(tab)).toContainEqual({ type: 'refresh', remote: true })
      expect((await stats(key)).refreshes).toBe(1)
    })

    test('with rotating refresh tokens, the other tab refreshes later with the rotated token', async () => {
      const key = uniqueKey('sync-rotate')
      const { auth, tab } = await setup(key)
      auth.setTokens(await login(key))
      await expect.poll(() => tabState(tab)).toEqual(stateOf(auth))

      await auth.refresh()
      await expect.poll(() => tabState(tab)).toEqual(stateOf(auth))
      const outcome = await commands.tabRun<string>(
        tab,
        `try { await auth.refresh(); return 'refreshed' } catch (error) { return error.code }`,
      )
      expect(outcome).toBe('refreshed')
      expect((await stats(key)).refreshes).toBe(2)
      await expect.poll(() => stateOf(auth)).toEqual(await tabState(tab))
      expect(auth.getRefreshToken()).toBe(`refresh-${key}-3`)
    })

    test('concurrent refreshes in both tabs make one request and both get its result', async () => {
      const key = uniqueKey('sync-single')
      // A slow refresh endpoint, so that both refreshes overlap
      const { auth, tab } = await setup(key, '&delay=300')
      auth.setTokens(await login(key))
      await expect.poll(() => tabState(tab)).toEqual(stateOf(auth))

      await commands.tabRun(
        tab,
        `window.pending = auth.refresh().then((t) => t.refreshToken, (e) => e.code)`,
      )
      const [fromMain, fromTab] = await Promise.all([
        auth.refresh(),
        commands.tabRun<string>(tab, 'return window.pending'),
      ])
      expect(fromMain.refreshToken).toBe(`refresh-${key}-2`)
      expect(fromTab).toBe(`refresh-${key}-2`)
      const { refreshes } = await stats(key)
      expect(refreshes).toBe(1)
      expect(await tabState(tab)).toEqual(stateOf(auth))
      expect((await tabEvents(tab)).filter((event) => event.type === 'error')).toEqual([])
    })

    test('scheduled refreshes of two tabs at the same moment make one request', async () => {
      const key = uniqueKey('sync-auto')
      if (fallback) disableChannelAndLocks()
      const tab = await syncTab(key, { fallback, autoRefresh: true })
      const auth = await create({
        storage: 'localStorage',
        syncTabs: true,
        refreshThreshold: 0,
        refreshToken: refresher(key),
      })
      await commands.tabRun(tab, 'auth.configure({ refreshThreshold: 0 })')
      // A short-lived token: both tabs schedule its refresh for the same moment
      auth.setTokens(await login(key, 2))
      await expect.poll(() => tabState(tab)).toEqual(stateOf(auth))

      await expect.poll(() => auth.getRefreshToken(), { timeout: 6000 }).toBe(`refresh-${key}-2`)
      await expect.poll(() => tabState(tab)).toEqual(stateOf(auth))
      const { refreshes } = await stats(key)
      expect(refreshes).toBe(1)
      auth.cancelScheduledRefresh()
      await commands.tabRun(tab, 'auth.cancelScheduledRefresh()')
    })

    test('logout() signs out this tab only; logout({ allTabs: true }) signs out every tab', async () => {
      const key = uniqueKey('sync-logout')
      const { auth, tab } = await setup(key)
      const other = await syncTab(key, { fallback })
      auth.setTokens(await login(key))
      await expect.poll(() => tabState(tab)).toEqual(stateOf(auth))
      await expect.poll(() => tabState(other)).toEqual(stateOf(auth))

      // A plain logout in `other` leaves this tab and `tab` signed in
      await commands.tabRun(other, 'auth.logout()')
      expect((await tabState(other)).authenticated).toBe(false)
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(auth.isAuthenticated()).toBe(true)
      expect((await tabState(tab)).authenticated).toBe(true)

      auth.logout({ allTabs: true })
      await expect
        .poll(() => tabState(tab))
        .toEqual({
          authenticated: false,
          accessToken: null,
          refreshToken: null,
        })
      await expect
        .poll(() => tabEvents(tab))
        .toContainEqual({ type: 'logout', remote: true, reason: 'tab-sync' })
      // `other` was signed out already: nothing to report there
      expect(
        (await tabEvents(other)).filter(
          (event) => event.remote === true && event.type === 'logout',
        ),
      ).toEqual([])
      expect(localStorage.getItem('authkeeper:tokens')).toBeNull()
    })

    test('leaves nothing behind in localStorage but the tokens', async () => {
      const key = uniqueKey('sync-clean')
      const { auth, tab } = await setup(key)
      auth.setTokens(await login(key))
      await expect.poll(() => tabState(tab)).toEqual(stateOf(auth))
      await commands.tabRun(tab, 'await auth.refresh()')
      await expect.poll(() => auth.getRefreshToken()).toBe(`refresh-${key}-2`)
      // (no sync message, no lease)
      expect(Object.keys(localStorage).filter((k) => k.startsWith('authkeeper'))).toEqual([
        'authkeeper:tokens',
      ])
    })
  })
}

describe('syncTabs: destroy()', () => {
  test('closes the channel and releases the refresh lock it holds', async () => {
    const key = uniqueKey('sync-destroy')
    const tab = await syncTab(key, { query: '&delay=3000' })
    const auth = await mainTab(key)
    auth.setTokens(await login(key))
    await expect.poll(() => tabState(tab)).toEqual(stateOf(auth))

    // The tab starts a slow refresh (holding the lock), then is destroyed
    await commands.tabRun(
      tab,
      `window.pending = auth.refresh().then(() => 'refreshed', (e) => e.code)`,
    )
    await expect
      .poll(() =>
        commands.tabRun<number>(tab, `return (await navigator.locks.query()).held.length`),
      )
      .toBe(1)
    await commands.tabRun(tab, 'auth.destroy()')
    expect(await commands.tabRun(tab, 'return channels.map((c) => c.isClosed)')).toEqual([true])
    await expect
      .poll(() =>
        commands.tabRun<number>(tab, `return (await navigator.locks.query()).held.length`),
      )
      .toBe(0)

    // This tab is not blocked by the destroyed one's lock (its slow request
    // reaches the server after this one and is rejected)
    const started = Date.now()
    await expect(auth.refresh()).resolves.toMatchObject({ refreshToken: `refresh-${key}-2` })
    expect(Date.now() - started).toBeLessThan(2000)
    expect(await commands.tabRun(tab, 'return window.pending')).toBe('REFRESH_FAILED')
  })

  test('fallback: removes the storage listener and the lease', async () => {
    const key = uniqueKey('sync-destroy-lease')
    disableChannelAndLocks()
    const tab = await syncTab(key, { fallback: true, query: '&delay=3000' })
    const auth = await mainTab(key)
    auth.setTokens(await login(key))
    await expect.poll(() => tabState(tab)).toEqual(stateOf(auth))

    await commands.tabRun(
      tab,
      `window.pending = auth.refresh().then(() => 'refreshed', (e) => e.code)`,
    )
    const leaseKey = 'authkeeper-sync:authkeeper:tokens:lease'
    await expect.poll(() => localStorage.getItem(leaseKey)).not.toBeNull()
    await commands.tabRun(tab, 'auth.destroy()')
    await expect.poll(() => localStorage.getItem(leaseKey)).toBeNull()
    await expect(auth.refresh()).resolves.toMatchObject({ refreshToken: `refresh-${key}-2` })
    expect(await commands.tabRun(tab, 'return window.pending')).toBe('REFRESH_FAILED')

    // Changes here no longer reach the destroyed instance
    const before = await tabEvents(tab)
    auth.logout({ allTabs: true })
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(await tabEvents(tab)).toEqual(before)
  })
})
