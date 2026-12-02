import { StrictMode } from 'react'
import { renderToString } from 'react-dom/server'
import { render, screen, act, renderHook } from '@testing-library/react'
import { vi } from 'vitest'
import { createAuthKeeper } from '../../../src/factory'
import { AuthProvider, useToken, useUser } from '../../../src/adapters/react'
import type { AuthKeeper } from '../../../src/types'
import { createTestToken } from '../../fixtures/test-tokens'

const flush = () => act(() => vi.advanceTimersByTimeAsync(0))

function TokenView({ onRender }: { onRender?: () => void }) {
  onRender?.()
  const { accessToken, refreshToken, isExpired, expiresAt } = useToken()
  return (
    <p>
      {`${accessToken ?? 'none'}|${refreshToken ?? 'none'}|${isExpired ? 'expired' : 'valid'}|${expiresAt ? 'exp' : 'noexp'}`}
    </p>
  )
}

function UserView({ onRender }: { onRender?: () => void }) {
  onRender?.()
  const { user, claims, getClaim } = useUser()
  return <p>{`${user ? 'user' : 'nobody'}|${String(claims.sub)}|${String(getClaim('email'))}`}</p>
}

describe('React useToken() / useUser()', () => {
  let auth: AuthKeeper
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <StrictMode>
      <AuthProvider auth={auth}>{children}</AuthProvider>
    </StrictMode>
  )

  beforeEach(async () => {
    vi.useFakeTimers()
    auth = await createAuthKeeper({
      autoRefresh: false,
      refreshToken: async () => ({ accessToken: createTestToken({ sub: 'refreshed' }) }),
    })
  })
  afterEach(() => {
    auth.destroy()
    vi.useRealTimers()
  })

  it('useToken() follows login, expiry and logout (StrictMode)', async () => {
    render(<TokenView />, { wrapper })
    expect(screen.getByText('none|none|valid|noexp')).toBeTruthy()

    act(() => auth.setTokens({ accessToken: 'a1', refreshToken: 'r1', expiresIn: 60 }))
    await flush()
    expect(screen.getByText('a1|r1|valid|exp')).toBeTruthy()

    await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(screen.getByText('a1|r1|expired|exp')).toBeTruthy()

    act(() => auth.logout())
    await flush()
    expect(screen.getByText('none|none|valid|noexp')).toBeTruthy()
  })

  it('useToken() returns a stable value and authFetch, re-rendering only for token changes', async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('ok'),
    )
    vi.stubGlobal('fetch', fetchMock)
    try {
      const onRender = vi.fn()
      const { result } = renderHook(
        () => {
          onRender()
          return useToken(auth)
        },
        { wrapper },
      )
      act(() => auth.setTokens({ accessToken: 'a1', expiresIn: 60 }))
      await flush()
      const first = result.current
      const renders = onRender.mock.calls.length

      // An error or a no-op logout changes no token: no re-render
      act(() =>
        auth.emit({
          type: 'error',
          error: new Error('x') as never,
          context: 'network',
          timestamp: 0,
        }),
      )
      act(() => auth.emit({ type: 'logout', reason: 'manual', timestamp: 0 }))
      await flush()
      expect(onRender).toHaveBeenCalledTimes(renders)
      expect(result.current).toBe(first)

      await act(() => first.authFetch('https://api.example.com/'))
      expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get('Authorization')).toBe(
        'Bearer a1',
      )

      act(() => auth.setTokens({ accessToken: 'a1', expiresIn: 120 })) // new expiry
      await flush()
      expect(result.current).not.toBe(first)
      expect(result.current.authFetch).toBe(first.authFetch)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('useUser() exposes the claims and re-renders only when the access token changes', async () => {
    const onRender = vi.fn()
    render(<UserView onRender={onRender} />, { wrapper })
    expect(screen.getByText('nobody|undefined|undefined')).toBeTruthy()

    const token = createTestToken({ sub: 'ann', email: 'ann@example.com' })
    act(() => auth.setTokens({ accessToken: token, refreshToken: 'r1', expiresIn: 60 }))
    await flush()
    expect(screen.getByText('user|ann|ann@example.com')).toBeTruthy()

    const renders = onRender.mock.calls.length
    act(() => auth.setTokens({ accessToken: token, refreshToken: 'r1', expiresIn: 120 })) // same token
    act(() =>
      auth.emit({
        type: 'error',
        error: new Error('x') as never,
        context: 'network',
        timestamp: 0,
      }),
    )
    await flush()
    expect(onRender).toHaveBeenCalledTimes(renders)

    await act(() => auth.refresh())
    await flush()
    expect(screen.getByText('user|refreshed|undefined')).toBeTruthy()
  })

  it('useUser() keeps its return value and getClaim stable while the user is unchanged', async () => {
    const { result } = renderHook(() => useUser(auth))
    expect(result.current.claims).toEqual({})
    act(() => auth.setTokens({ accessToken: createTestToken({ sub: 'u', roles: ['a'] }) }))
    await flush()
    const first = result.current
    expect(first.getClaim('roles')).toEqual(['a'])
    expect(first.claims).toBe(first.user)
    act(() =>
      auth.emit({
        type: 'error',
        error: new Error('x') as never,
        context: 'network',
        timestamp: 0,
      }),
    )
    await flush()
    expect(result.current).toBe(first)
  })

  it('render signed out on the server', () => {
    auth.setTokens({ accessToken: createTestToken({ sub: 'ann' }), refreshToken: 'r1' })
    const html = renderToString(
      <AuthProvider auth={auth}>
        <TokenView />
        <UserView />
      </AuthProvider>,
    )
    expect(html).toContain('none|none|valid|noexp')
    expect(html).toContain('nobody|undefined|undefined')
  })

  it('unsubscribe on unmount and throw without an instance', () => {
    const view = render(
      <>
        <TokenView />
        <UserView />
      </>,
      { wrapper },
    )
    act(() => auth.setTokens({ accessToken: 'a1', expiresIn: 60 }))
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    view.unmount()
    vi.runOnlyPendingTimers() // event deliveries
    expect(vi.getTimerCount()).toBe(0)

    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => renderHook(() => useToken())).toThrow(/useToken\(\).*AuthProvider/)
    expect(() => renderHook(() => useUser())).toThrow(/useUser\(\).*AuthProvider/)
  })
})
