import { defineComponent, effectScope, h, nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import { vi } from 'vitest'
import { createAuthKeeper } from '../../../src/factory'
import { authKeeperPlugin, injectAuth, provideAuth, useAuth } from '../../../src/adapters/vue'
import type { AuthKeeper } from '../../../src/types'
import { createTestToken } from '../../fixtures/test-tokens'

const Status = defineComponent({
  setup() {
    const { isAuthenticated, user, error } = useAuth()
    return () =>
      h(
        'p',
        `${isAuthenticated.value ? `in:${String(user.value?.sub)}` : 'out'}${error.value ? ` error:${error.value.message}` : ''}`,
      )
  },
})

describe('Vue adapter', () => {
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

  const flush = async () => {
    await vi.advanceTimersByTimeAsync(0)
    await nextTick()
  }

  it('renders and follows login, refresh, errors and logout (provideAuth)', async () => {
    const Parent = defineComponent({
      setup() {
        provideAuth(auth)
        return () => h(Status)
      },
    })
    const wrapper = mount(Parent)
    expect(wrapper.text()).toBe('out')

    auth.setTokens({ accessToken: createTestToken({ sub: 'ann' }), refreshToken: 'r1' })
    await flush()
    expect(wrapper.text()).toBe('in:ann')

    await auth.refresh()
    await flush()
    expect(wrapper.text()).toBe('in:refreshed')

    auth.emit({ type: 'error', error: new Error('x') as never, context: 'network', timestamp: 0 })
    await flush()
    expect(wrapper.text()).toBe('in:refreshed error:x')

    auth.logout()
    await flush()
    expect(wrapper.text()).toBe('out error:x')
  })

  it('works app-wide with authKeeperPlugin and stops on unmount', async () => {
    const wrapper = mount(Status, { global: { plugins: [authKeeperPlugin(auth)] } })
    auth.setTokens({ accessToken: 'opaque', expiresIn: 60 })
    await flush()
    expect(wrapper.text()).toBe('in:undefined')
    expect(vi.getTimerCount()).toBe(1) // expiry wake-up
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('accepts the instance as an argument, exposes actions, stop() outside a scope', async () => {
    const result = useAuth(auth) // no component / effect scope
    result.setTokens({ accessToken: 'opaque', refreshToken: 'r1' })
    await flush()
    expect(result.isAuthenticated.value).toBe(true)
    expect(result.accessToken.value).toBe('opaque')
    await result.refresh()
    await flush()
    expect(result.user.value).toMatchObject({ sub: 'refreshed' })
    expect(result.expiresAt.value).toBeNull()
    result.logout()
    await flush()
    expect(result.isAuthenticated.value).toBe(false)
    result.stop()
    auth.setTokens({ accessToken: 'again' })
    await flush()
    expect(result.isAuthenticated.value).toBe(false)
  })

  it('stops when its effect scope is disposed', async () => {
    const scope = effectScope()
    const result = scope.run(() => useAuth(auth))!
    scope.stop()
    auth.setTokens({ accessToken: 'opaque' })
    await flush()
    expect(result.isAuthenticated.value).toBe(false)
  })

  it('injectAuth() / useAuth() throw without a provided instance', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const Bare = defineComponent({
      setup() {
        injectAuth()
        return () => null
      },
    })
    expect(() => mount(Bare)).toThrow(/provideAuth/)
    expect(() => mount(Status)).toThrow(/provideAuth/)
  })
})
