/**
 * Svelte bindings: readable auth, token and user stores
 *
 * Implements the Svelte store contract directly (no runtime import of
 * `svelte`), so it works with Svelte 3, 4 and 5 (`$auth` in components).
 */

import type { AuthFetch, AuthKeeper, LogoutOptions, TokenPayload, TokenSet } from '../../types'
import {
  createAuthSource,
  readClaim,
  type AuthSource,
  type AuthState,
  type TokenState,
} from '../auth-source'

/**
 * Svelte readable store contract
 */
export interface Readable<T> {
  /** `run` is called now and on every change; returns the unsubscribe function */
  subscribe(run: (value: T) => void, invalidate?: () => void): () => void
}

/**
 * Readable store of the auth state, plus actions
 */
export interface AuthStore extends Readable<AuthState> {
  setTokens: (tokens: TokenSet) => void
  logout: (options?: LogoutOptions) => void
  refresh: () => Promise<TokenSet>
}

/**
 * Readable store of the tokens, plus an authenticated fetch
 */
export interface TokenStore extends Readable<TokenState> {
  /** `fetch` that adds the access token (and refreshes on 401): `auth.createFetch()` */
  authFetch: AuthFetch
}

/**
 * Readable store of the decoded access token payload (null when signed out or
 * for opaque tokens)
 */
export interface UserStore extends Readable<TokenPayload | null> {
  /** One claim of the current payload */
  getClaim: <K extends keyof TokenPayload>(key: K) => TokenPayload[K] | undefined
}

/**
 * Store of `read(source)` that listens to the instance only while it has
 * subscribers and notifies them only when the snapshot changes
 */
function readable<T>(
  source: AuthSource,
  read: (source: AuthSource) => T,
): Readable<T>['subscribe'] {
  const subscribers = new Set<{ run: (value: T) => void }>()
  let stop: (() => void) | null = null
  let value = read(source)

  return function subscribe(run: (value: T) => void): () => void {
    const entry = { run }
    if (subscribers.size === 0) {
      value = read(source)
      stop = source.subscribe(() => {
        const next = read(source)
        if (next === value) return
        value = next
        Array.from(subscribers).forEach((subscriber) => subscriber.run(value))
      })
    }
    subscribers.add(entry)
    run(value)
    return () => {
      if (!subscribers.delete(entry)) return
      if (subscribers.size === 0 && stop) {
        stop()
        stop = null
      }
    }
  }
}

/**
 * Create a readable store of the auth state for an AuthKeeper instance. It
 * listens to the instance only while it has subscribers.
 */
export function createAuthStore(auth: AuthKeeper): AuthStore {
  return {
    subscribe: readable(createAuthSource(auth), (source) => source.getState()),
    setTokens: (tokens) => auth.setTokens(tokens),
    logout: (options) => auth.logout(options),
    refresh: () => auth.refresh(),
  }
}

/**
 * Create a readable store of the tokens. It updates when a token or the expiry
 * changes and listens to the instance only while it has subscribers.
 */
export function createTokenStore(auth: AuthKeeper): TokenStore {
  return {
    subscribe: readable(createAuthSource(auth), (source) => source.getTokenState()),
    authFetch: auth.createFetch(),
  }
}

/**
 * Create a readable store of the decoded access token payload. It updates when
 * the access token changes and listens to the instance only while it has
 * subscribers.
 */
export function createUserStore(auth: AuthKeeper): UserStore {
  const source = createAuthSource(auth)
  return {
    subscribe: readable(source, () => source.getState().user),
    getClaim: (key) => readClaim(source.getState().user, key),
  }
}
