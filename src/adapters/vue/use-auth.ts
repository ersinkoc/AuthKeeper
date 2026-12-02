/**
 * Vue 3 bindings: provideAuth() / injectAuth() and the useAuth() composable
 */

import {
  computed,
  getCurrentScope,
  inject,
  onScopeDispose,
  provide,
  shallowRef,
  type App,
  type ComputedRef,
  type InjectionKey,
  type ShallowRef,
} from 'vue'
import {
  AuthError,
  type AuthKeeper,
  type LogoutOptions,
  type TokenPayload,
  type TokenSet,
} from '../../types'
import { createAuthSource, type AuthSource } from '../auth-source'

const AUTH_KEY: InjectionKey<AuthKeeper> = Symbol('authkeeper')

/**
 * Provide an AuthKeeper instance to the component's descendants
 * (call in `setup()`; for the whole app use `app.use(authKeeperPlugin(auth))`)
 */
export function provideAuth(auth: AuthKeeper): void {
  provide(AUTH_KEY, auth)
}

/**
 * The provided AuthKeeper instance (call in `setup()`)
 * @throws {AuthError} CONFIG_ERROR when none was provided
 */
export function injectAuth(): AuthKeeper {
  const auth = inject(AUTH_KEY, null)
  if (!auth) {
    throw new AuthError(
      'CONFIG_ERROR',
      'No AuthKeeper provided: call provideAuth(auth) in an ancestor',
    )
  }
  return auth
}

/**
 * Vue plugin: `app.use(authKeeperPlugin(auth))` provides the instance app-wide
 */
export function authKeeperPlugin(auth: AuthKeeper): { install(app: App): void } {
  return {
    install(app: App) {
      app.provide(AUTH_KEY, auth)
    },
  }
}

/**
 * A shallow ref of `read(source)`, updated while the calling component (or
 * effect scope) lives. It only triggers when the snapshot changes.
 * @internal
 */
export function useSnapshot<T>(
  auth: AuthKeeper | undefined,
  read: (source: AuthSource) => T,
): { instance: AuthKeeper; state: Readonly<ShallowRef<T>>; stop: () => void } {
  const instance = auth ?? injectAuth()
  const source = createAuthSource(instance)
  const state = shallowRef(read(source))
  const stop = source.subscribe(() => {
    state.value = read(source)
  })
  if (getCurrentScope()) onScopeDispose(stop)
  return { instance, state, stop }
}

/**
 * useAuth() return value: read-only refs plus actions
 */
export interface UseAuthReturn {
  isAuthenticated: ComputedRef<boolean>
  accessToken: ComputedRef<string | null>
  user: ComputedRef<TokenPayload | null>
  expiresAt: ComputedRef<Date | null>
  error: ComputedRef<AuthError | null>
  setTokens: (tokens: TokenSet) => void
  logout: (options?: LogoutOptions) => void
  refresh: () => Promise<TokenSet>
  /** Stop updating (done automatically when the component / effect scope is disposed) */
  stop: () => void
}

/**
 * Reactive auth state. Updates after login, logout, refresh and error events
 * and when the access token expires; stops when the calling component (or
 * effect scope) is disposed.
 *
 * @param auth - Instance to use (default: the provided one)
 */
export function useAuth(auth?: AuthKeeper): UseAuthReturn {
  const { instance, state, stop } = useSnapshot(auth, (source) => source.getState())
  return {
    isAuthenticated: computed(() => state.value.isAuthenticated),
    accessToken: computed(() => state.value.accessToken),
    user: computed(() => state.value.user),
    expiresAt: computed(() => state.value.expiresAt),
    error: computed(() => state.value.error),
    setTokens: (tokens) => instance.setTokens(tokens),
    logout: (options) => instance.logout(options),
    refresh: () => instance.refresh(),
    stop,
  }
}
