/**
 * Two real tabs of one browser profile (Chromium pages of the same context):
 * what they share through Web Storage, the `storage` events the browser sends
 * between them, and what each tab does on its own. Multi-tab sync (`syncTabs`,
 * `logout({ allTabs })`, BroadcastChannel) is documented as not implemented,
 * so these tests pin down the behaviour without it.
 * Run with `npm run test:browser`.
 */
import { afterEach, describe, expect, test } from 'vitest'
import { commands, create, destroyAll, login, refresher, stats, uniqueKey } from './harness'

const openTabs: string[] = []

afterEach(async () => {
  destroyAll()
  for (const id of openTabs.splice(0)) await commands.closeTab(id)
  localStorage.clear()
  sessionStorage.clear()
})

/** A second tab with its own AuthKeeper instance as `window.auth` */
async function secondTab(key: string, storage: string): Promise<string> {
  const id = await commands.openTab()
  openTabs.push(id)
  await commands.tabRun(
    id,
    `
    window.storageEvents = []
    window.addEventListener('storage', (event) => {
      // (createAuthKeeper() probes the storage with a test key: not a session change)
      if (!event.key?.startsWith('authkeeper:')) return
      window.storageEvents.push({ key: event.key, cleared: event.newValue === null })
    })
    window.auth = await AK.createAuthKeeper({
      storage: '${storage}',
      autoRefresh: false,
      refreshToken: async (refreshToken) => {
        const response = await fetch('/__test/auth/refresh?key=${key}', {
          method: 'POST',
          body: JSON.stringify({ refreshToken }),
        })
        if (!response.ok) throw new Error('refresh failed: ' + response.status)
        return response.json()
      },
    })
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

describe('two tabs with localStorage', () => {
  test('a tab opened after the login restores the session', async () => {
    const key = uniqueKey('restore')
    const auth = await create({ storage: 'localStorage', refreshToken: refresher(key) })
    auth.setTokens(await login(key))

    const tab = await secondTab(key, 'localStorage')
    expect(await tabState(tab)).toEqual({
      authenticated: true,
      accessToken: auth.getAccessToken(),
      refreshToken: auth.getRefreshToken(),
    })
  })

  test('the other tab gets storage events, but stays signed in until it reloads (no tab sync)', async () => {
    const key = uniqueKey('logout')
    const auth = await create({ storage: 'localStorage', refreshToken: refresher(key) })
    auth.setTokens(await login(key))
    const tab = await secondTab(key, 'localStorage')

    auth.logout()
    await expect
      .poll(() => commands.tabRun(tab, 'return window.storageEvents'))
      .toEqual([{ key: 'authkeeper:tokens', cleared: true }])
    expect((await tabState(tab)).authenticated).toBe(true)

    // A new instance (a reload of that tab) reads the signed-out storage.
    await commands.tabRun(
      tab,
      `auth.destroy(); window.auth = await AK.createAuthKeeper({ storage: 'localStorage', refreshToken: async () => { throw new Error('none') } })`,
    )
    expect(await tabState(tab)).toEqual({
      authenticated: false,
      accessToken: null,
      refreshToken: null,
    })
  })

  test('a login in one tab reaches the other through storage only', async () => {
    const key = uniqueKey('login')
    const tab = await secondTab(key, 'localStorage')
    const auth = await create({ storage: 'localStorage', refreshToken: refresher(key) })
    auth.setTokens(await login(key))

    await expect
      .poll(() => commands.tabRun(tab, 'return window.storageEvents'))
      .toEqual([{ key: 'authkeeper:tokens', cleared: false }])
    expect((await tabState(tab)).authenticated).toBe(false)
  })

  test('each tab refreshes on its own: with rotating refresh tokens the second refresh is rejected', async () => {
    const key = uniqueKey('rotate')
    const auth = await create({
      storage: 'localStorage',
      autoRefresh: false,
      refreshToken: refresher(key),
    })
    auth.setTokens(await login(key))
    const tab = await secondTab(key, 'localStorage')
    const shared = (await tabState(tab)).refreshToken
    expect(shared).toBe(auth.getRefreshToken())

    await auth.refresh()
    // The rotated tokens are persisted for tabs opened from now on ...
    expect(JSON.parse(localStorage.getItem('authkeeper:tokens')!)).toMatchObject({
      accessToken: auth.getAccessToken(),
      refreshToken: auth.getRefreshToken(),
    })
    // ... while the open tab still holds the rotated-out refresh token.
    expect((await tabState(tab)).refreshToken).toBe(shared)
    const outcome = await commands.tabRun<string>(
      tab,
      `try { await auth.refresh(); return 'refreshed' } catch (error) { return error.code }`,
    )
    expect(outcome).toBe('REFRESH_FAILED')
    expect((await stats(key)).refreshes).toBeGreaterThanOrEqual(2)
    // The first tab's session is untouched by the other tab's failure.
    expect(auth.isAuthenticated()).toBe(true)
    expect(JSON.parse(localStorage.getItem('authkeeper:tokens')!)).toMatchObject({
      refreshToken: auth.getRefreshToken(),
    })
  })
})

describe('sessionStorage', () => {
  test('a session is per tab: another tab starts signed out and its logout does not touch this tab', async () => {
    const key = uniqueKey('session')
    const auth = await create({ storage: 'sessionStorage', refreshToken: refresher(key) })
    auth.setTokens(await login(key))
    expect(sessionStorage.getItem('authkeeper:tokens')).not.toBeNull()
    expect(localStorage.getItem('authkeeper:tokens')).toBeNull()

    const tab = await secondTab(key, 'sessionStorage')
    expect((await tabState(tab)).authenticated).toBe(false)
    await commands.tabRun(
      tab,
      `auth.setTokens({ accessToken: '${auth.getAccessToken()}' }); auth.logout()`,
    )
    // No storage event crosses tabs for sessionStorage.
    expect(await commands.tabRun(tab, 'return window.storageEvents')).toEqual([])
    expect(sessionStorage.getItem('authkeeper:tokens')).not.toBeNull()
  })
})
