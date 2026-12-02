/**
 * React bindings: <RequireAuth> and withAuth()
 */

import {
  createElement,
  forwardRef,
  Fragment,
  useEffect,
  useRef,
  useSyncExternalStore,
  type ComponentPropsWithRef,
  type ComponentType,
  type ElementType,
  type ForwardRefExoticComponent,
  type ReactElement,
  type ReactNode,
} from 'react'
import type { AuthKeeper, TokenPayload } from '../../types'
import type { AuthState } from '../auth-source'
import { useAuthInstance, useAuthSource } from './use-auth'

/**
 * Why <RequireAuth> did not render its children: signed out, or signed in
 * without the required roles / permissions
 */
export type UnauthorizedReason = 'unauthenticated' | 'forbidden'

/** 'pending' on the server and during hydration, before the client state is known */
type Access = 'pending' | 'authorized' | UnauthorizedReason

/**
 * <RequireAuth> props
 */
export interface RequireAuthProps {
  /** Rendered only while authorized */
  children?: ReactNode
  /** Rendered while signed out or not allowed (default: nothing) */
  fallback?: ReactNode
  /**
   * Rendered on the server and during hydration, before the client auth state
   * is known (default: nothing)
   */
  loadingFallback?: ReactNode
  /** The user needs at least one of these roles (`roles` claim) */
  roles?: readonly string[]
  /** The user needs every one of these permissions (`permissions` claim) */
  permissions?: readonly string[]
  /**
   * Called after rendering the fallback, once each time access is lost (e.g.
   * to redirect to a login page)
   */
  onUnauthorized?: (reason: UnauthorizedReason) => void
  /** Instance to use (default: the one from <AuthProvider>) */
  auth?: AuthKeeper
}

function claimList(user: TokenPayload | null, key: 'roles' | 'permissions'): readonly unknown[] {
  const value = user?.[key]
  return Array.isArray(value) ? value : []
}

function checkAccess(
  state: AuthState,
  roles: readonly string[] | undefined,
  permissions: readonly string[] | undefined,
): Access {
  if (!state.isAuthenticated) return 'unauthenticated'
  const userRoles = claimList(state.user, 'roles')
  const userPermissions = claimList(state.user, 'permissions')
  if (roles?.length && !roles.some((role) => userRoles.includes(role))) return 'forbidden'
  if (permissions && !permissions.every((p) => userPermissions.includes(p))) return 'forbidden'
  return 'authorized'
}

const getServerAccess = (): Access => 'pending'

/**
 * Render `children` only while the user is signed in (and has the required
 * roles / permissions), else `fallback`.
 *
 * Re-renders only when access changes. On the server and during hydration it
 * renders `loadingFallback`, so protected content never appears before the
 * client state is known and the server markup matches the hydration render.
 */
export function RequireAuth({
  children,
  fallback = null,
  loadingFallback = null,
  roles,
  permissions,
  onUnauthorized,
  auth,
}: RequireAuthProps): ReactElement {
  const instance = useAuthInstance(auth, '<RequireAuth>')
  const source = useAuthSource(instance)
  const access = useSyncExternalStore(
    source.subscribe,
    () => checkAccess(source.getState(), roles, permissions),
    getServerAccess,
  )

  // The reason last reported, so StrictMode's repeated effects report it once
  const reported = useRef<UnauthorizedReason | null>(null)
  useEffect(() => {
    if (access === 'authorized' || access === 'pending') {
      reported.current = null
    } else if (reported.current !== access) {
      reported.current = access
      onUnauthorized?.(access)
    }
    // A new onUnauthorized (e.g. an inline arrow) is no reason to report again
  }, [access])

  const content =
    access === 'authorized' ? children : access === 'pending' ? loadingFallback : fallback
  return createElement(Fragment, null, content)
}

/**
 * withAuth() options: <RequireAuth> props
 */
export type WithAuthOptions = Omit<RequireAuthProps, 'children'>

/** A component's name; forwardRef() / memo() components are named after the inner one */
function nameOf(component: object): string | undefined {
  const { displayName, name, render, type } = component as {
    displayName?: string
    name?: string
    render?: object
    type?: object
  }
  const inner = render ?? type
  return displayName || name || (inner && nameOf(inner))
}

/**
 * Wrap a component in <RequireAuth>. The wrapper forwards its ref to the
 * component and is named `withAuth(Name)`.
 */
export function withAuth<
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- accepts any component's props
  C extends ComponentType<any>,
>(
  Component: C,
  options: WithAuthOptions = {},
): ForwardRefExoticComponent<ComponentPropsWithRef<C>> {
  const Inner: ElementType = Component
  const Wrapped = forwardRef<unknown, object>((props, ref) =>
    createElement(RequireAuth, options, createElement(Inner, { ...props, ref })),
  )
  Wrapped.displayName = `withAuth(${nameOf(Component) || 'Component'})`
  return Wrapped as unknown as ForwardRefExoticComponent<ComponentPropsWithRef<C>>
}
