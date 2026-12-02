import { Component, createRef, forwardRef, memo, StrictMode, type ReactNode } from 'react'
import { hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { render, screen, act } from '@testing-library/react'
import { vi } from 'vitest'
import { createAuthKeeper } from '../../../src/factory'
import { AuthProvider, RequireAuth, withAuth } from '../../../src/adapters/react'
import type { AuthKeeper } from '../../../src/types'
import { createTestToken } from '../../fixtures/test-tokens'

const flush = () => act(() => vi.advanceTimersByTimeAsync(0))

describe('React <RequireAuth> / withAuth()', () => {
  let auth: AuthKeeper
  const wrapper = ({ children }: { children: ReactNode }) => (
    <StrictMode>
      <AuthProvider auth={auth}>{children}</AuthProvider>
    </StrictMode>
  )

  beforeEach(async () => {
    vi.useFakeTimers()
    auth = await createAuthKeeper({ autoRefresh: false, refreshToken: vi.fn() })
  })
  afterEach(() => {
    auth.destroy()
    vi.useRealTimers()
  })

  it('renders children only while signed in; reports each loss of access once (StrictMode)', async () => {
    const onUnauthorized = vi.fn()
    render(
      <RequireAuth fallback={<p>login</p>} onUnauthorized={onUnauthorized}>
        <p>secret</p>
      </RequireAuth>,
      { wrapper },
    )
    expect(screen.getByText('login')).toBeTruthy()
    expect(onUnauthorized.mock.calls).toEqual([['unauthenticated']])

    act(() => auth.setTokens({ accessToken: 'opaque' }))
    await flush()
    expect(screen.getByText('secret')).toBeTruthy()

    act(() => auth.logout())
    await flush()
    expect(screen.getByText('login')).toBeTruthy()
    expect(screen.queryByText('secret')).toBeNull()
    expect(onUnauthorized.mock.calls).toEqual([['unauthenticated'], ['unauthenticated']])
  })

  it('renders nothing without a fallback and does not re-render while access is unchanged', async () => {
    const renders = vi.fn()
    function Secret() {
      renders()
      return <p>secret</p>
    }
    const view = render(
      <RequireAuth auth={auth}>
        <Secret />
      </RequireAuth>,
    )
    expect(view.container.innerHTML).toBe('')

    act(() => auth.setTokens({ accessToken: 'opaque', refreshToken: 'r1' }))
    await flush()
    const count = renders.mock.calls.length
    act(() =>
      auth.emit({
        type: 'error',
        error: new Error('x') as never,
        context: 'network',
        timestamp: 0,
      }),
    )
    act(() => auth.setTokens({ accessToken: 'opaque2', refreshToken: 'r2' }))
    await flush()
    expect(renders).toHaveBeenCalledTimes(count)
  })

  it('checks roles (any of) and permissions (all of)', async () => {
    const onUnauthorized = vi.fn()
    const guard = (props: { roles?: string[]; permissions?: string[] }) => (
      <RequireAuth {...props} fallback={<p>denied</p>} onUnauthorized={onUnauthorized}>
        <p>allowed</p>
      </RequireAuth>
    )
    const view = render(guard({ roles: ['admin'] }), { wrapper })
    const login = (claims: Record<string, unknown>) => {
      act(() => auth.setTokens({ accessToken: createTestToken({ sub: 'u', ...claims }) }))
    }
    const expectAccess = async (props: { roles?: string[]; permissions?: string[] }) => {
      view.rerender(guard(props))
      await flush()
      return screen.queryByText('allowed') ? 'allowed' : 'denied'
    }

    login({ roles: ['user', 'admin'], permissions: ['read', 'write'] })
    expect(await expectAccess({ roles: ['admin', 'owner'] })).toBe('allowed')
    expect(await expectAccess({ roles: ['owner'] })).toBe('denied')
    expect(await expectAccess({ roles: [] })).toBe('allowed')
    expect(await expectAccess({ permissions: ['read', 'write'] })).toBe('allowed')
    expect(await expectAccess({ permissions: ['read', 'delete'] })).toBe('denied')
    expect(await expectAccess({ roles: ['user'], permissions: ['read'] })).toBe('allowed')

    login({ roles: 'admin' }) // not an array
    expect(await expectAccess({ roles: ['admin'] })).toBe('denied')

    act(() => auth.setTokens({ accessToken: 'opaque' })) // no claims
    expect(await expectAccess({ permissions: ['read'] })).toBe('denied')
    expect(await expectAccess({})).toBe('allowed')
    expect(onUnauthorized.mock.calls.map(([reason]) => reason)).toEqual([
      'unauthenticated',
      'forbidden', // roles: ['owner']
      'forbidden', // permissions: ['read', 'delete']
      'forbidden', // roles claim not an array; still forbidden with the opaque token
    ])
  })

  it('renders loadingFallback on the server and hydrates without showing protected content', async () => {
    auth.setTokens({ accessToken: 'opaque' })
    const renders = vi.fn()
    function Secret() {
      renders()
      return <p>secret</p>
    }
    const app = (
      <AuthProvider auth={auth}>
        <RequireAuth fallback={<p>login</p>} loadingFallback={<p>loading</p>}>
          <Secret />
        </RequireAuth>
      </AuthProvider>
    )
    const html = renderToString(app)
    expect(html).toBe('<p>loading</p>')
    expect(renders).not.toHaveBeenCalled()

    const container = document.createElement('div')
    container.innerHTML = html
    document.body.appendChild(container)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const seen: string[] = []
    const observer = new MutationObserver(() => seen.push(container.innerHTML))
    observer.observe(container, { childList: true, subtree: true, characterData: true })
    let root: ReturnType<typeof hydrateRoot> | undefined
    await act(async () => {
      root = hydrateRoot(container, app)
      await vi.advanceTimersByTimeAsync(0)
    })
    observer.disconnect()
    expect(error).not.toHaveBeenCalled() // no hydration mismatch
    expect(container.innerHTML).toBe('<p>secret</p>')
    expect(seen.every((markup) => !markup.includes('login'))).toBe(true)
    act(() => root!.unmount())
    container.remove()
  })

  it('renders nothing on the server by default', () => {
    const html = renderToString(
      <AuthProvider auth={auth}>
        <RequireAuth fallback={<p>login</p>}>
          <p>secret</p>
        </RequireAuth>
      </AuthProvider>,
    )
    expect(html).toBe('')
  })

  it('throws without an instance', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => render(<RequireAuth />)).toThrow(/<RequireAuth>.*AuthProvider/)
  })

  it('withAuth() guards the component, forwards props and refs, and names itself', async () => {
    const Input = forwardRef<HTMLInputElement, { label: string }>(function TextInput(
      { label },
      ref,
    ) {
      return <input ref={ref} aria-label={label} />
    })
    const Guarded = withAuth(Input, { fallback: <p>login</p> })
    expect(Guarded.displayName).toBe('withAuth(TextInput)')

    const ref = createRef<HTMLInputElement>()
    render(<Guarded ref={ref} label="name" />, { wrapper })
    expect(screen.getByText('login')).toBeTruthy()
    expect(ref.current).toBeNull()

    act(() => auth.setTokens({ accessToken: 'opaque' }))
    await flush()
    expect(ref.current).toBe(screen.getByLabelText('name'))
  })

  it('withAuth() works with class and plain function components', async () => {
    class Panel extends Component<{ text: string }> {
      static displayName = 'AdminPanel'
      override render() {
        return <p>{this.props.text}</p>
      }
    }
    function Plain({ text }: { text: string }) {
      return <p>{text}</p>
    }
    const GuardedPanel = withAuth(Panel, { auth })
    expect(GuardedPanel.displayName).toBe('withAuth(AdminPanel)')
    expect(withAuth(Plain).displayName).toBe('withAuth(Plain)')
    expect(withAuth(memo(Plain)).displayName).toBe('withAuth(Plain)')
    expect(withAuth(() => null).displayName).toBe('withAuth(Component)')

    const ref = createRef<Panel>()
    auth.setTokens({ accessToken: 'opaque' })
    render(<GuardedPanel ref={ref} text="panel" />)
    expect(screen.getByText('panel')).toBeTruthy()
    expect(ref.current).toBeInstanceOf(Panel)
    await flush()
  })
})
