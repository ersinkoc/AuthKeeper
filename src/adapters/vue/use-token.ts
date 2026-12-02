/**
 * Vue 3 bindings: the useToken() and useUser() composables
 */

import { computed, type ComputedRef } from 'vue'
import type { AuthFetch, AuthKeeper, TokenPayload } from '../../types'
import { NO_CLAIMS, readClaim } from '../auth-source'
import { useSnapshot } from './use-auth'

/**
 * useToken() return value: read-only refs plus an authenticated fetch
 */
export interface UseTokenReturn {
  accessToken: ComputedRef<string | null>
  /** Null when none is stored (e.g. an httpOnly cookie) */
  refreshToken: ComputedRef<string | null>
  /** An access token is set but has expired */
  isExpired: ComputedRef<boolean>
  expiresAt: ComputedRef<Date | null>
  /** `fetch` that adds the access token (and refreshes on 401): `auth.createFetch()` */
  authFetch: AuthFetch
  /** Stop updating (done automatically when the component / effect scope is disposed) */
  stop: () => void
}

/**
 * Reactive tokens. Update when a token or the expiry changes (login, refresh,
 * logout, expiry); stop when the calling component (or effect scope) is
 * disposed.
 *
 * @param auth - Instance to use (default: the provided one)
 */
export function useToken(auth?: AuthKeeper): UseTokenReturn {
  const { instance, state, stop } = useSnapshot(auth, (source) => source.getTokenState())
  return {
    accessToken: computed(() => state.value.accessToken),
    refreshToken: computed(() => state.value.refreshToken),
    isExpired: computed(() => state.value.isExpired),
    expiresAt: computed(() => state.value.expiresAt),
    authFetch: instance.createFetch(),
    stop,
  }
}

/**
 * useUser() return value
 */
export interface UseUserReturn {
  /** Decoded access token payload (null when signed out or for opaque tokens) */
  user: ComputedRef<TokenPayload | null>
  /** The payload's claims (empty when there is no user) */
  claims: ComputedRef<TokenPayload>
  /** One claim of the current payload (reactive inside computed / templates) */
  getClaim: <K extends keyof TokenPayload>(key: K) => TokenPayload[K] | undefined
  /** Stop updating (done automatically when the component / effect scope is disposed) */
  stop: () => void
}

/**
 * Reactive decoded access token payload. Updates when the access token
 * changes; stops when the calling component (or effect scope) is disposed.
 *
 * @param auth - Instance to use (default: the provided one)
 */
export function useUser(auth?: AuthKeeper): UseUserReturn {
  const { state, stop } = useSnapshot(auth, (source) => source.getState().user)
  return {
    user: computed(() => state.value),
    claims: computed(() => state.value ?? NO_CLAIMS),
    getClaim: (key) => readClaim(state.value, key),
    stop,
  }
}
