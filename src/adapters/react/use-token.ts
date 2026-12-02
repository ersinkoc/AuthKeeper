/**
 * React bindings: useToken() and useUser()
 */

import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type { AuthFetch, AuthKeeper, TokenPayload } from '../../types'
import { NO_CLAIMS, NO_TOKEN_STATE, readClaim, type TokenState } from '../auth-source'
import { useAuthInstance, useAuthSource } from './use-auth'

/**
 * useToken() return value: the token state plus an authenticated fetch
 */
export interface UseTokenReturn extends TokenState {
  /** `fetch` that adds the access token (and refreshes on 401): `auth.createFetch()` */
  authFetch: AuthFetch
}

const getServerTokenState = (): TokenState => NO_TOKEN_STATE
const getServerUser = (): TokenPayload | null => null

/**
 * Subscribe a component to the tokens.
 *
 * Re-renders only when a token or the expiry changes (login, refresh, logout,
 * expiry). On the server and during hydration there are no tokens.
 *
 * @param auth - Instance to use (default: the one from <AuthProvider>)
 */
export function useToken(auth?: AuthKeeper): UseTokenReturn {
  const instance = useAuthInstance(auth, 'useToken()')
  const source = useAuthSource(instance)
  const state = useSyncExternalStore(source.subscribe, source.getTokenState, getServerTokenState)
  const authFetch = useMemo(() => instance.createFetch(), [instance])
  return useMemo(() => ({ ...state, authFetch }), [state, authFetch])
}

/**
 * useUser() return value
 */
export interface UseUserReturn {
  /** Decoded access token payload (null when signed out or for opaque tokens) */
  user: TokenPayload | null
  /** The payload's claims (empty when there is no user) */
  claims: TokenPayload
  /** One claim of the payload */
  getClaim: <K extends keyof TokenPayload>(key: K) => TokenPayload[K] | undefined
}

/**
 * Subscribe a component to the decoded access token payload.
 *
 * Re-renders only when the access token changes. On the server and during
 * hydration there is no user.
 *
 * @param auth - Instance to use (default: the one from <AuthProvider>)
 */
export function useUser(auth?: AuthKeeper): UseUserReturn {
  const instance = useAuthInstance(auth, 'useUser()')
  const source = useAuthSource(instance)
  const user = useSyncExternalStore(source.subscribe, () => source.getState().user, getServerUser)
  const getClaim = useCallback(
    <K extends keyof TokenPayload>(key: K) => readClaim(user, key),
    [user],
  )
  return useMemo(() => ({ user, claims: user ?? NO_CLAIMS, getClaim }), [user, getClaim])
}
