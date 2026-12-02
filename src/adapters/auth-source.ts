/**
 * Framework-neutral view of an AuthKeeper instance, shared by the React, Vue
 * and Svelte adapters: a cached state snapshot plus a change subscription.
 */

import type { AuthError, AuthKeeper, TokenPayload } from '../types'

/** Longest delay setTimeout supports (2^31 - 1 ms) */
const MAX_TIMEOUT_DELAY = 2_147_483_647

/**
 * Authentication state exposed by the adapters
 */
export interface AuthState {
  /** An access token is set and has not expired */
  isAuthenticated: boolean
  /** Current access token */
  accessToken: string | null
  /** Decoded access token payload (null for opaque tokens or no token) */
  user: TokenPayload | null
  /** Access token expiry */
  expiresAt: Date | null
  /** Last error reported while subscribed (cleared by a login or refresh) */
  error: AuthError | null
}

/** State used on the server and during hydration */
export const SIGNED_OUT_STATE: AuthState = Object.freeze({
  isAuthenticated: false,
  accessToken: null,
  user: null,
  expiresAt: null,
  error: null,
})

/**
 * Token state exposed by `useToken()` / `createTokenStore()`
 */
export interface TokenState {
  /** Current access token */
  accessToken: string | null
  /** Current refresh token (null when none is stored, e.g. an httpOnly cookie) */
  refreshToken: string | null
  /** An access token is set but has expired */
  isExpired: boolean
  /** Access token expiry */
  expiresAt: Date | null
}

/** Token state used on the server and during hydration */
export const NO_TOKEN_STATE: TokenState = Object.freeze({
  accessToken: null,
  refreshToken: null,
  isExpired: false,
  expiresAt: null,
})

/** Claims of a signed-out user (or an opaque token) */
export const NO_CLAIMS: TokenPayload = Object.freeze({})

/**
 * One claim of a decoded token payload
 * @internal
 */
export function readClaim<K extends keyof TokenPayload>(
  user: TokenPayload | null,
  key: K,
): TokenPayload[K] | undefined {
  return user ? user[key] : undefined
}

/**
 * Snapshot source for one AuthKeeper instance
 * @internal
 */
export interface AuthSource {
  /** Current state; the same object until something changes */
  getState: () => AuthState
  /** Current token state; the same object until a token or the expiry changes */
  getTokenState: () => TokenState
  /**
   * Call `listener` after login, logout, refresh, error events and when the
   * access token expires. Returns the unsubscribe function.
   */
  subscribe: (listener: () => void) => () => void
}

/**
 * Create the snapshot source used by the adapters
 * @internal
 */
export function createAuthSource(auth: AuthKeeper): AuthSource {
  let state: AuthState | null = null
  let error: AuthError | null = null

  function getState(): AuthState {
    const accessToken = auth.getAccessToken()
    const isAuthenticated = auth.isAuthenticated()
    const expiresAt = auth.getExpiresAt()
    if (
      state &&
      state.accessToken === accessToken &&
      state.isAuthenticated === isAuthenticated &&
      state.expiresAt?.getTime() === expiresAt?.getTime() &&
      state.error === error
    ) {
      return state
    }
    const user =
      state && state.accessToken === accessToken ? state.user : accessToken ? auth.decode() : null
    state = { isAuthenticated, accessToken, user, expiresAt, error }
    return state
  }

  let tokenState: TokenState | null = null

  function getTokenState(): TokenState {
    const { accessToken, isAuthenticated, expiresAt } = getState()
    const refreshToken = auth.getRefreshToken()
    const isExpired = accessToken !== null && !isAuthenticated
    if (
      tokenState &&
      tokenState.accessToken === accessToken &&
      tokenState.refreshToken === refreshToken &&
      tokenState.isExpired === isExpired &&
      tokenState.expiresAt?.getTime() === expiresAt?.getTime()
    ) {
      return tokenState
    }
    tokenState = { accessToken, refreshToken, isExpired, expiresAt }
    return tokenState
  }

  function subscribe(listener: () => void): () => void {
    let timer: ReturnType<typeof setTimeout> | null = null

    // Expiry changes isAuthenticated without an event: wake up at expiry
    const scheduleExpiry = (): void => {
      if (timer) clearTimeout(timer)
      timer = null
      const ms = auth.getAccessToken() ? auth.getTimeUntilExpiry() : null
      if (!ms) return
      timer = setTimeout(
        () => {
          timer = null
          listener()
          scheduleExpiry()
        },
        Math.min(ms, MAX_TIMEOUT_DELAY),
      )
    }

    const changed = (): void => {
      scheduleExpiry()
      listener()
    }
    const onSession = (): void => {
      error = null
      changed()
    }

    const offs = [
      auth.on('login', onSession),
      auth.on('refresh', onSession),
      auth.on('logout', changed),
      auth.on('error', (event) => {
        error = event.error
        changed()
      }),
    ]
    scheduleExpiry()

    return () => {
      offs.forEach((off) => off())
      if (timer) clearTimeout(timer)
      timer = null
    }
  }

  return { getState, getTokenState, subscribe }
}
