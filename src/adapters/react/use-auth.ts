/**
 * React bindings: <AuthProvider> and useAuth()
 */

import {
  createContext,
  createElement,
  useContext,
  useMemo,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from 'react'
import { AuthError, type AuthKeeper, type LogoutOptions, type TokenSet } from '../../types'
import { createAuthSource, SIGNED_OUT_STATE, type AuthSource, type AuthState } from '../auth-source'

const AuthContext = createContext<AuthKeeper | null>(null)

/**
 * <AuthProvider> props
 */
export interface AuthProviderProps {
  /** Instance returned by `createAuthKeeper()` */
  auth: AuthKeeper
  children?: ReactNode
}

/**
 * Make an AuthKeeper instance available to `useAuth()` / `useAuthKeeper()`
 */
export function AuthProvider({ auth, children }: AuthProviderProps): ReactElement {
  return createElement(AuthContext.Provider, { value: auth }, children)
}

/**
 * The AuthKeeper instance from the nearest <AuthProvider>
 * @throws {AuthError} CONFIG_ERROR outside an <AuthProvider>
 */
export function useAuthKeeper(): AuthKeeper {
  const auth = useContext(AuthContext)
  if (!auth) {
    throw new AuthError('CONFIG_ERROR', 'useAuthKeeper() must be used inside <AuthProvider>')
  }
  return auth
}

/**
 * useAuth() return value: the auth state plus actions
 */
export interface UseAuthReturn extends AuthState {
  /** Store tokens (e.g. after your login request) */
  setTokens: (tokens: TokenSet) => void
  logout: (options?: LogoutOptions) => void
  refresh: () => Promise<TokenSet>
}

const getServerState = (): AuthState => SIGNED_OUT_STATE

/**
 * The given instance, else the one from <AuthProvider>
 * @internal
 */
export function useAuthInstance(auth: AuthKeeper | undefined, caller: string): AuthKeeper {
  const fromContext = useContext(AuthContext)
  const instance = auth ?? fromContext
  if (!instance) {
    throw new AuthError(
      'CONFIG_ERROR',
      `${caller} needs an AuthKeeper instance: pass it or render inside <AuthProvider auth={...}>`,
    )
  }
  return instance
}

/**
 * The snapshot source of an instance, kept for the component's lifetime
 * @internal
 */
export function useAuthSource(instance: AuthKeeper): AuthSource {
  return useMemo(() => createAuthSource(instance), [instance])
}

/**
 * Subscribe a component to the auth state.
 *
 * Re-renders after login, logout, refresh and error events and when the
 * access token expires. On the server and during hydration the state is
 * signed out; the client state follows right after hydration.
 *
 * @param auth - Instance to use (default: the one from <AuthProvider>)
 */
export function useAuth(auth?: AuthKeeper): UseAuthReturn {
  const instance = useAuthInstance(auth, 'useAuth()')
  const source = useAuthSource(instance)
  const state = useSyncExternalStore(source.subscribe, source.getState, getServerState)

  const actions = useMemo(
    () => ({
      setTokens: (tokens: TokenSet) => instance.setTokens(tokens),
      logout: (options?: LogoutOptions) => instance.logout(options),
      refresh: () => instance.refresh(),
    }),
    [instance],
  )

  return useMemo(() => ({ ...state, ...actions }), [state, actions])
}
