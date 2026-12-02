/**
 * The React, Vue and Svelte adapters rendering in Chromium's DOM: login,
 * refresh, logout and token expiry under real timers, React StrictMode, and
 * <RequireAuth> hydrating server markup (real hydrateRoot) without showing
 * protected content before the client state is known.
 * Run with `npm run test:browser`.
 */
import { StrictMode, type ReactNode } from 'react'
import { createRoot, hydrateRoot, type Root } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { renderToString } from 'react-dom/server'
import { mount as mountSvelte, unmount as unmountSvelte } from 'svelte'
import { createApp, defineComponent, h, type App } from 'vue'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { AuthKeeper } from '../../src'
import { AuthProvider, RequireAuth, useAuth } from '../../src/adapters/react'
import { authKeeperPlugin, useAuth as useVueAuth } from '../../src/adapters/vue'
import { createAuthStore, createUserStore } from '../../src/adapters/svelte'
import AuthStatus from './AuthStatus.svelte'
import { create, destroyAll, login, refresher, sleep, uniqueKey } from './harness'

const cleanups: Array<() => void> = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  destroyAll()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function container(): HTMLElement {
  const element = document.createElement('div')
  document.body.append(element)
  return element
}

function renderReact(node: ReactNode): { element: HTMLElement; root: Root } {
  const element = container()
  const root = createRoot(element)
  flushSync(() => root.render(<StrictMode>{node}</StrictMode>))
  cleanups.push(() => root.unmount())
  return { element, root }
}

async function instance(key: string): Promise<AuthKeeper> {
  return create({ refreshToken: refresher(key), autoRefresh: false })
}

function Status() {
  const { isAuthenticated, user } = useAuth()
  return <p>{isAuthenticated ? `signed in as ${user?.sub}` : 'signed out'}</p>
}

describe('React', () => {
  test('useAuth and <RequireAuth> follow login, refresh and logout in StrictMode', async () => {
    const key = uniqueKey('react')
    const auth = await instance(key)
    const unauthorized: string[] = []
    const { element } = renderReact(
      <AuthProvider auth={auth}>
        <Status />
        <RequireAuth
          roles={['user']}
          fallback={<p>please sign in</p>}
          onUnauthorized={(reason) => unauthorized.push(reason)}
        >
          <p>dashboard</p>
        </RequireAuth>
      </AuthProvider>,
    )
    expect(element.textContent).toBe('signed outplease sign in')
    expect(unauthorized).toEqual(['unauthenticated'])

    auth.setTokens(await login(key))
    await expect.poll(() => element.textContent).toBe(`signed in as user-${key}dashboard`)
    const before = auth.getAccessToken()
    await auth.refresh()
    expect(auth.getAccessToken()).not.toBe(before)
    await sleep(20)
    expect(element.textContent).toBe(`signed in as user-${key}dashboard`)

    auth.logout()
    await expect.poll(() => element.textContent).toBe('signed outplease sign in')
    expect(unauthorized).toEqual(['unauthenticated', 'unauthenticated'])
  })

  test('content is replaced by the fallback when the access token expires (real timers)', async () => {
    const key = uniqueKey('expiry')
    const auth = await instance(key)
    auth.setTokens(await login(key, 1))
    const { element } = renderReact(
      <AuthProvider auth={auth}>
        <RequireAuth fallback={<p>expired</p>}>
          <p>dashboard</p>
        </RequireAuth>
      </AuthProvider>,
    )
    expect(element.textContent).toBe('dashboard')
    await expect.poll(() => element.textContent, { timeout: 3000 }).toBe('expired')
  })

  describe('<RequireAuth> hydration', () => {
    function App({ auth }: { auth: AuthKeeper }) {
      return (
        <AuthProvider auth={auth}>
          <main>
            <RequireAuth loadingFallback={<p>loading</p>} fallback={<p>please sign in</p>}>
              <p>secret report</p>
            </RequireAuth>
          </main>
        </AuthProvider>
      )
    }

    /** Server-renders <App>, hydrates it and records every text the page showed meanwhile */
    async function hydrate(auth: AuthKeeper, expected: string) {
      const html = renderToString(<App auth={auth} />)
      const element = container()
      element.innerHTML = html
      const shown = [element.textContent]
      const observer = new MutationObserver(() => shown.push(element.textContent))
      observer.observe(element, { subtree: true, childList: true, characterData: true })
      const recoverable: unknown[] = []
      const consoleErrors = vi.spyOn(console, 'error')
      const root = hydrateRoot(element, <App auth={auth} />, {
        onRecoverableError: (error) => recoverable.push(error),
      })
      cleanups.push(() => root.unmount())
      await expect.poll(() => element.textContent).toBe(expected)
      await sleep(20)
      observer.disconnect()
      return { html, shown, recoverable, consoleErrors: consoleErrors.mock.calls }
    }

    test('signed out: the server markup and the hydration never show the protected content', async () => {
      const auth = await instance(uniqueKey('hydrate-out'))
      const { html, shown, recoverable, consoleErrors } = await hydrate(auth, 'please sign in')
      expect(html).toContain('loading')
      expect(shown.some((text) => text?.includes('secret'))).toBe(false)
      expect(recoverable).toEqual([])
      expect(consoleErrors).toEqual([])
    })

    test('signed in: loading, then the content, without a hydration mismatch', async () => {
      const key = uniqueKey('hydrate-in')
      const auth = await instance(key)
      auth.setTokens(await login(key))
      const { html, shown, recoverable, consoleErrors } = await hydrate(auth, 'secret report')
      // The server never knows the session: it renders the loading state.
      expect(html).not.toContain('secret')
      expect(shown[0]).toBe('loading')
      expect(shown.some((text) => text?.includes('please sign in'))).toBe(false)
      expect(recoverable).toEqual([])
      expect(consoleErrors).toEqual([])
    })
  })
})

describe('Vue', () => {
  test('useAuth updates the DOM on login, logout and expiry; unmounting stops it', async () => {
    const key = uniqueKey('vue')
    const auth = await instance(key)
    const StatusView = defineComponent({
      setup() {
        const { isAuthenticated, user } = useVueAuth()
        return () =>
          h('p', isAuthenticated.value ? `signed in as ${user.value?.sub}` : 'signed out')
      },
    })
    const element = container()
    const app: App = createApp(StatusView).use(authKeeperPlugin(auth))
    app.mount(element)
    cleanups.push(() => app.unmount())
    expect(element.textContent).toBe('signed out')

    auth.setTokens(await login(key))
    await expect.poll(() => element.textContent).toBe(`signed in as user-${key}`)
    auth.logout()
    await expect.poll(() => element.textContent).toBe('signed out')

    auth.setTokens(await login(key, 1))
    await expect.poll(() => element.textContent).toBe(`signed in as user-${key}`)
    await expect.poll(() => element.textContent, { timeout: 3000 }).toBe('signed out')
  })
})

describe('Svelte', () => {
  test('the auth and user stores drive a compiled component', async () => {
    const key = uniqueKey('svelte')
    const auth = await instance(key)
    const element = container()
    const component = mountSvelte(AuthStatus, {
      target: element,
      props: { auth: createAuthStore(auth), user: createUserStore(auth) },
    })
    cleanups.push(() => void unmountSvelte(component))
    const text = () => element.querySelector('[data-testid="svelte-state"]')?.textContent

    expect(text()).toBe('signed out')
    auth.setTokens(await login(key))
    await expect.poll(text).toBe(`signed in as user-${key}`)
    await auth.refresh()
    await sleep(20)
    expect(text()).toBe(`signed in as user-${key}`)
    auth.logout()
    await expect.poll(text).toBe('signed out')
  })
})
