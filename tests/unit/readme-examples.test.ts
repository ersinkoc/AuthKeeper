/**
 * README examples, kept compiling (tsconfig.test.json) and running.
 */

import { vi } from 'vitest'
import {
  createAuthKeeper,
  type AuthError,
  type Plugin,
  type AuthKeeper,
  type TokenSet,
} from '../../src/index'

describe('README examples', () => {
  const realFetch = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('Quick Start, fetch interception, events, decoding and custom plugins', async () => {
    globalThis.fetch = vi.fn(async () => new Response('{}'))

    // Quick Start
    const auth = await createAuthKeeper({
      refreshToken: async (refreshToken): Promise<TokenSet> => {
        const res = await fetch('/api/auth/refresh', {
          method: 'POST',
          body: JSON.stringify({ refreshToken }),
        })
        return res.json()
      },
      autoRefresh: true,
      refreshThreshold: 60,
    })
    auth.setTokens({
      accessToken: 'your-access-token',
      refreshToken: 'your-refresh-token',
      expiresIn: 3600,
    })

    // Token storage
    const persisted = await createAuthKeeper({
      refreshToken: async () => ({ accessToken: 'x' }),
      storage: 'localStorage',
    })
    persisted.destroy()

    // Fetch interception
    const authFetch = auth.createFetch({
      retry401: true,
      includeUrls: [/^https:\/\/api\.example\.com\//],
      excludeUrls: ['/public/'],
    })
    const response = await authFetch('https://api.example.com/users')
    expect(response.ok).toBe(true)

    // Events
    auth.on('login', (event) => void event.tokens)
    auth.on('logout', (event) => void event.reason)
    auth.on('refresh', (event) => void event.tokens)
    auth.on('error', (event) => {
      const code: AuthError['code'] = event.error.code
      void code
    })

    // JWT decoding
    const payload = auth.decode()
    void payload?.sub
    const { sub, email, exp } = auth.getClaims(['sub', 'email', 'exp'])
    void [sub, email, exp]

    // Custom plugins
    const myPlugin: Plugin = {
      name: 'my-plugin',
      version: '1.0.0',
      type: 'optional',
      install(_kernel: AuthKeeper) {
        return { myMethod() {} }
      },
      uninstall() {},
    }
    await auth.register(myPlugin)
    expect(auth.listPlugins().map((p) => p.name)).toContain('my-plugin')

    auth.logout()
    auth.destroy()
  })

  it('Cross-tab sync', async () => {
    const synced = await createAuthKeeper({
      refreshToken: async () => ({ accessToken: 'x' }),
      storage: 'localStorage',
      syncTabs: true,
    })
    synced.on('login', (event) => {
      if (event.remote) void event.sourceTabId
    })
    synced.logout()
    synced.logout({ allTabs: true })
    synced.destroy()
  })
})
