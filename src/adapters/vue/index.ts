/**
 * Vue Adapter
 *
 * `useAuth()` composable, `provideAuth()` / `injectAuth()` and
 * `authKeeperPlugin()` (Vue 3.2+).
 */

export { useAuth, provideAuth, injectAuth, authKeeperPlugin } from './use-auth'
export type { UseAuthReturn } from './use-auth'
export type { AuthState } from '../auth-source'
