import { computed, defineComponent, effectScope, h, nextTick, watch } from 'vue'
import { mount } from '@vue/test-utils'
import { vi } from 'vitest'
import { createAuthKeeper } from '../../../src/factory'
import { authKeeperPlugin, useToken, useUser } from '../../../src/adapters/vue'
import type { AuthKeeper } from '../../../src/types'
import { createTestToken } from '../../fixtures/test-tokens'

describe('Vue useToken() / useUser()', () => {
  let auth: AuthKeeper

  beforeEach(async () => {
    vi.useFakeTimers()
    auth = await createAuthKeeper({ autoRefresh: false, refreshToken: vi.fn() })
  })
  afterEach(() => {
    auth.destroy()
    vi.useRealTimers()
  })

  const flush = async () => {
    await vi.advanceTimersByTimeAsync(0)
    await nextTick()
  }

  it('render the provided instance and stop on unmount', async () => {
    const View = defineComponent({
      setup() {
        const { accessToken, refreshToken, isExpired } = useToken()
        const { user, getClaim } = useUser()
        const email = computed(() => getClaim('email'))
        return () =>
          h(
            'p',
            `${accessToken.value ?? 'none'}|${refreshToken.value ?? 'none'}|${isExpired.value ? 'expired' : 'valid'}|${String(user.value?.sub)}|${String(email.value)}`,
          )
      },
    })
    const wrapper = mount(View, { global: { plugins: [authKeeperPlugin(auth)] } })
    expect(wrapper.text()).toBe('none|none|valid|undefined|undefined')

    const token = createTestToken({ sub: 'ann', email: 'ann@example.com' })
    auth.setTokens({ accessToken: token, refreshToken: 'r1', expiresIn: 60 })
    await flush()
    expect(wrapper.text()).toBe(`${token}|r1|valid|ann|ann@example.com`)

    await vi.advanceTimersByTimeAsync(60_000)
    await nextTick()
    expect(wrapper.text()).toBe(`${token}|r1|expired|ann|ann@example.com`)

    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('useToken() in an effect scope: stable snapshots, authFetch, cleanup on dispose', async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('ok'),
    )
    vi.stubGlobal('fetch', fetchMock)
    try {
      const scope = effectScope()
      const result = scope.run(() => useToken(auth))!
      const changes = vi.fn()
      scope.run(() => watch(() => [result.accessToken.value, result.expiresAt.value], changes))

      auth.setTokens({ accessToken: 'a1', expiresIn: 60 })
      await flush()
      expect(result.accessToken.value).toBe('a1')
      expect(result.expiresAt.value).toBeInstanceOf(Date)
      expect(changes).toHaveBeenCalledTimes(1)

      auth.emit({ type: 'error', error: new Error('x') as never, context: 'network', timestamp: 0 })
      await flush()
      expect(changes).toHaveBeenCalledTimes(1)

      await result.authFetch('https://api.example.com/')
      expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get('Authorization')).toBe(
        'Bearer a1',
      )

      scope.stop()
      auth.logout()
      await flush()
      expect(result.accessToken.value).toBe('a1')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('useUser() claims, getClaim() and stop() outside a scope', async () => {
    const result = useUser(auth)
    expect(result.user.value).toBeNull()
    expect(result.claims.value).toEqual({})
    expect(result.getClaim('sub')).toBeUndefined()

    auth.setTokens({ accessToken: createTestToken({ sub: 'u', roles: ['admin'] }) })
    await flush()
    expect(result.claims.value).toBe(result.user.value)
    expect(result.getClaim('roles')).toEqual(['admin'])

    result.stop()
    auth.logout()
    await flush()
    expect(result.user.value).toMatchObject({ sub: 'u' })
  })
})
