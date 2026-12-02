import { StrictMode } from 'react'
import { renderToString } from 'react-dom/server'
import { render, screen, act, renderHook } from '@testing-library/react'
import { vi } from 'vitest'
import { createAuthKeeper } from '../../../src/factory'
import { AuthProvider, useAuth, useAuthKeeper } from '../../../src/adapters/react'
import type { AuthKeeper } from '../../../src/types'
import { createTestToken } from '../../fixtures/test-tokens'

const flush = () => act(() => vi.advanceTimersByTimeAsync(0))

function Status({ onRender }: { onRender?: () => void }) {
  onRender?.()
  const { isAuthenticated, user, error } = useAuth()
  return (
    <p>
      {isAuthenticated ? `in:${String(user?.sub)}` : 'out'}
      {error ? ` error:${error.message}` : ''}
    </p>
  )
}

describe('React adapter', () => {
  let auth: AuthKeeper
  const refreshToken = vi.fn(async () => ({
    accessToken: createTestToken({ sub: 'refreshed' }),
    refreshToken: 'r2',
  }))

  beforeEach(async () => {
    vi.useFakeTimers()
    auth = await createAuthKeeper({ autoRefresh: false, refreshToken })
  })
  afterEach(() => {
    auth.destroy()
    vi.useRealTimers()
  })

  it('renders and follows login, refresh, errors and logout (StrictMode)', async () => {
    render(
      <StrictMode>
        <AuthProvider auth={auth}>
          <Status />
        </AuthProvider>
      </StrictMode>,
    )
    expect(screen.getByText('out')).toBeTruthy()

    act(() => auth.setTokens({ accessToken: createTestToken({ sub: 'ann' }), refreshToken: 'r1' }))
    await flush()
    expect(screen.getByText('in:ann')).toBeTruthy()

    await act(() => auth.refresh())
    await flush()
    expect(screen.getByText('in:refreshed')).toBeTruthy()

    act(() =>
      auth.emit({
        type: 'error',
        error: new Error('x') as never,
        context: 'network',
        timestamp: 0,
      }),
    )
    await flush()
    expect(screen.getByText('in:refreshed error:x')).toBeTruthy()

    act(() => auth.logout())
    await flush()
    expect(screen.getByText('out error:x')).toBeTruthy()
  })

  it('unsubscribes on unmount', async () => {
    const offs: Array<ReturnType<typeof vi.fn>> = []
    const on = auth.on.bind(auth)
    vi.spyOn(auth, 'on').mockImplementation(((type: never, handler: never) => {
      const off = vi.fn(on(type, handler))
      offs.push(off)
      return off
    }) as typeof auth.on)
    const view = render(<Status />, {
      wrapper: ({ children }) => <AuthProvider auth={auth}>{children}</AuthProvider>,
    })
    expect(offs.length).toBeGreaterThan(0)
    view.unmount()
    expect(offs.every((off) => off.mock.calls.length === 1)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not re-render for events that change nothing', async () => {
    const onRender = vi.fn()
    render(
      <AuthProvider auth={auth}>
        <Status onRender={onRender} />
      </AuthProvider>,
    )
    const renders = onRender.mock.calls.length
    act(() => auth.emit({ type: 'logout', reason: 'manual', timestamp: 0 }))
    await flush()
    expect(onRender).toHaveBeenCalledTimes(renders)
  })

  it('accepts the instance as an argument and exposes actions', async () => {
    const { result } = renderHook(() => useAuth(auth))
    const first = result.current
    act(() => first.setTokens({ accessToken: 'opaque', refreshToken: 'r1' }))
    await flush()
    expect(result.current.isAuthenticated).toBe(true)
    expect(result.current.setTokens).toBe(first.setTokens)
    await act(() => result.current.refresh())
    act(() => result.current.logout())
    await flush()
    expect(result.current.accessToken).toBeNull()
  })

  it('renders signed out on the server', () => {
    auth.setTokens({ accessToken: 'opaque' })
    const html = renderToString(
      <AuthProvider auth={auth}>
        <Status />
      </AuthProvider>,
    )
    expect(html).toContain('out')
  })

  it('useAuthKeeper() returns the provided instance; both hooks throw without one', () => {
    const { result } = renderHook(() => useAuthKeeper(), {
      wrapper: ({ children }) => <AuthProvider auth={auth}>{children}</AuthProvider>,
    })
    expect(result.current).toBe(auth)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => renderHook(() => useAuth())).toThrow(/AuthProvider/)
    expect(() => renderHook(() => useAuthKeeper())).toThrow(/AuthProvider/)
  })
})
