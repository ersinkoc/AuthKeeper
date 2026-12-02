/**
 * React Adapter
 *
 * `<AuthProvider>`, `useAuth()`, `useToken()`, `useUser()`, `useAuthKeeper()`,
 * `<RequireAuth>` and `withAuth()` (React 18+).
 */

export { AuthProvider, useAuth, useAuthKeeper } from './use-auth'
export { useToken, useUser } from './use-token'
export { RequireAuth, withAuth } from './require-auth'
export type { AuthProviderProps, UseAuthReturn } from './use-auth'
export type { UseTokenReturn, UseUserReturn } from './use-token'
export type { RequireAuthProps, UnauthorizedReason, WithAuthOptions } from './require-auth'
export type { AuthState, TokenState } from '../auth-source'
