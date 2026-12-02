/**
 * Svelte bindings: a readable auth store
 *
 * Implements the Svelte store contract directly (no runtime import of
 * `svelte`), so it works with Svelte 3, 4 and 5 (`$auth` in components).
 */

import type { AuthKeeper, LogoutOptions, TokenSet } from '../../types'
import { createAuthSource, type AuthState } from '../auth-source'

/**
 * Readable store of the auth state, plus actions
 */
export interface AuthStore {
  /** Svelte store contract: `run` is called now and on every change */
  subscribe(run: (value: AuthState) => void, invalidate?: () => void): () => void
  setTokens: (tokens: TokenSet) => void
  logout: (options?: LogoutOptions) => void
  refresh: () => Promise<TokenSet>
}

/**
 * Create a readable store for an AuthKeeper instance. It listens to the
 * instance only while it has subscribers.
 */
export function createAuthStore(auth: AuthKeeper): AuthStore {
  const source = createAuthSource(auth)
  const subscribers = new Set<{ run: (value: AuthState) => void }>()
  let stop: (() => void) | null = null
  let value = source.getState()

  function subscribe(run: (value: AuthState) => void): () => void {
    const entry = { run }
    if (subscribers.size === 0) {
      value = source.getState()
      stop = source.subscribe(() => {
        const next = source.getState()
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

  return {
    subscribe,
    setTokens: (tokens) => auth.setTokens(tokens),
    logout: (options) => auth.logout(options),
    refresh: () => auth.refresh(),
  }
}
