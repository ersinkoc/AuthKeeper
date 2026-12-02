/**
 * Svelte Adapter
 *
 * `createAuthStore()`, `createTokenStore()` and `createUserStore()`: readable
 * stores (`$auth`) for Svelte 3, 4 and 5.
 */

export { createAuthStore, createTokenStore, createUserStore } from './auth-store'
export type { AuthStore, Readable, TokenStore, UserStore } from './auth-store'
export type { AuthState, TokenState } from '../auth-source'
