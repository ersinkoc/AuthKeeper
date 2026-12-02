/**
 * Vue Adapter
 *
 * `useAuth()`, `useToken()` and `useUser()` composables, `provideAuth()` /
 * `injectAuth()` and `authKeeperPlugin()` (Vue 3.2+).
 */

export { useAuth, provideAuth, injectAuth, authKeeperPlugin } from './use-auth'
export { useToken, useUser } from './use-token'
export type { UseAuthReturn } from './use-auth'
export type { UseTokenReturn, UseUserReturn } from './use-token'
export type { AuthState } from '../auth-source'
