# 🔐 AuthKeeper

> A micro-kernel authentication library with plugin-based architecture

[![CI](https://github.com/ersinkoc/AuthKeeper/actions/workflows/ci.yml/badge.svg)](https://github.com/ersinkoc/AuthKeeper/actions/workflows/ci.yml)
[![Coverage](https://img.shields.io/badge/coverage-100%25-brightgreen)]()
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-blue)]()
[![License](https://img.shields.io/badge/license-MIT-blue)]()

AuthKeeper is a lightweight, plugin-based authentication library that provides JWT token management, automatic refresh, and fetch interception with a clean, modular architecture.

## ✨ Features

- 🔌 **Plugin-Based Architecture** - Extensible micro-kernel design
- 🔄 **Automatic Token Refresh** - Smart refresh with queuing and retry logic
- 🎯 **Fetch Interception** - Automatic auth header injection and 401 retry
- 💾 **Flexible Storage** - Memory (default), localStorage, sessionStorage, cookie, or custom adapters
- 📡 **Event System** - Subscribe to auth lifecycle events
- 🔒 **JWT Support** - Built-in JWT decoding and expiry checks (signatures are verified by your server, not here)
- 🍪 **Cookie Support** - Parse and serialize cookies (`parseCookies`, `serializeCookie`, ...)
- ⚡ **Zero Dependencies** - Pure TypeScript implementation
- 🧪 **100% Tested** - 100% line/branch coverage, enforced in CI
- 📦 **Tree-Shakeable** - Only bundle what you use

## 📦 Installation

```bash
npm install @oxog/authkeeper
# or
yarn add @oxog/authkeeper
# or
pnpm add @oxog/authkeeper
# or
bun add @oxog/authkeeper
```

## 🚀 Quick Start

```typescript
import { createAuthKeeper } from '@oxog/authkeeper'

// Create AuthKeeper instance
const auth = await createAuthKeeper({
  refreshToken: async (refreshToken) => {
    const res = await fetch('/api/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ refreshToken }),
    })
    return res.json()
  },
  autoRefresh: true,
  refreshThreshold: 60, // Refresh 60s before expiry
})

// Set initial tokens
auth.setTokens({
  accessToken: 'your-access-token',
  refreshToken: 'your-refresh-token',
  expiresIn: 3600, // 1 hour
})

// Create authenticated fetch
const authFetch = auth.createFetch()

// Make authenticated requests
const response = await authFetch('/api/protected')
```

## 📚 Core Concepts

### Micro-Kernel Architecture

AuthKeeper uses a plugin-based architecture where most functionality is provided by plugins:

```
┌─────────────────────────────────────┐
│          AuthKeeper Kernel          │
│  (Orchestrates plugins & events)    │
└─────────────────────────────────────┘
           │
           ├──► TokenStore Plugin (State Management)
           ├──► TokenDecoder Plugin (JWT Decoding)
           ├──► RefreshEngine Plugin (Auto-Refresh)
           └──► FetchInterceptor Plugin (HTTP Interception)
```

### Core Plugins

All core plugins are automatically registered when using `createAuthKeeper()`:

- **token-store** - Manages token state and expiration
- **token-decoder** - Decodes JWT tokens (no signature verification)
- **refresh-engine** - Handles automatic token refresh with retry logic
- **fetch-interceptor** - Injects auth headers and handles 401 responses

## 🎯 Usage Examples

### Token Management

```typescript
// Set tokens
auth.setTokens({
  accessToken: 'access-token',
  refreshToken: 'refresh-token',
  expiresIn: 3600, // seconds
})

// Get tokens
const accessToken = auth.getAccessToken()
const refreshToken = auth.getRefreshToken()

// Check authentication
if (auth.isAuthenticated()) {
  console.log('User is authenticated')
}

// Check expiration
if (auth.isExpired()) {
  console.log('Token is expired')
}

// Get expiry info
const expiresAt = auth.getExpiresAt()
const timeUntilExpiry = auth.getTimeUntilExpiry()

// Clear tokens
auth.clearTokens()
```

If neither `expiresIn` nor `expiresAt` is given, the expiry is taken from the
access token's JWT `exp` claim (opaque tokens without an expiry never expire
client-side).

### Token Storage

Tokens are kept in memory by default (the safest option: not reachable by
other scripts and not persisted). To survive page reloads, choose a
persistent storage:

```typescript
const auth = await createAuthKeeper({
  refreshToken: refreshFn,
  storage: 'localStorage', // 'memory' | 'localStorage' | 'sessionStorage' | 'cookie' | StorageAdapter
})
```

- Persisted tokens are restored by `createAuthKeeper()` and auto-refresh resumes.
  If the restored access token has already expired and a refresh token is
  stored, a refresh starts in the background right away (unless
  `autoRefresh: false`); `await auth.refresh()` waits for it, and a failure is
  reported like any refresh failure (`error` event, `onError`).
- `logout()` / `clearTokens()` remove them; `destroy()` does not.
- Corrupt entries are discarded; storage failures are reported as `error`
  events with `context: 'storage'` instead of throwing.
- Unavailable storage (SSR, disabled storage) falls back to memory.
- `'cookie'` writes `Secure; SameSite=Strict; Path=/` cookies. Cookies set from
  JavaScript cannot be `HttpOnly`.

> ⚠️ localStorage, sessionStorage and JavaScript-set cookies are readable by any
> script on the page. Prefer memory storage plus an `HttpOnly` refresh cookie set
> by your server where possible.

### Manual Token Refresh

```typescript
// Manually refresh tokens
try {
  const newTokens = await auth.refresh()
  console.log('Tokens refreshed:', newTokens)
} catch (error) {
  console.error('Refresh failed:', error)
}
```

### Automatic Refresh

```typescript
// Auto-refresh is enabled by default
const auth = await createAuthKeeper({
  refreshToken: refreshFn,
  autoRefresh: true, // default
  refreshThreshold: 60, // Refresh 60s before expiry
})

// Tokens will be refreshed automatically when they're about to expire
```

### Fetch Interception

```typescript
// Create authenticated fetch
const authFetch = auth.createFetch({
  retry401: true, // Refresh and retry on 401 (up to maxRetries, default 1)
  includeUrls: [/^https:\/\/api\.example\.com\//], // Only add auth to these URLs
  excludeUrls: ['/public/'], // Except these
})

// Use like normal fetch
const response = await authFetch('https://api.example.com/users')
const data = await response.json()
```

URL patterns: a `RegExp` is tested against the full URL; a string matches if it
appears anywhere in the URL **before** the query string / fragment. Without
`includeUrls` the token is sent to **every** URL, so set `includeUrls` (ideally
anchored RegExps for your API origin) whenever the app talks to third parties.

`auth.wrapFetch(fetch)` replaces `globalThis.fetch` with an authenticated
version (default `createFetch()` options); `auth.destroy()` restores it.

### Event Handling

```typescript
// Subscribe to events
auth.on('login', (event) => {
  console.log('User logged in:', event.tokens)
})

auth.on('logout', (event) => {
  console.log('User logged out:', event.reason)
})

// Fired for token refreshes ('login' is only fired by setTokens() calls)
auth.on('refresh', (event) => {
  console.log('Tokens refreshed:', event.tokens)
})

// Refresh failures (event.context === 'refresh'), storage failures
// (event.context === 'storage') and plugin install failures
// (event.context === 'plugin'); event.error is an AuthError
auth.on('error', (event) => {
  console.error('Auth error:', event.error.code, event.error)
})
```

Handlers run asynchronously, on the next tick after the change. An event goes
to the handlers that were subscribed when it happened (and are still
subscribed when it is delivered): subscribing right after `setTokens()` does
not replay that login. `destroy()` cancels deliveries that have not run yet.

Errors thrown by your callbacks never fail the operation that called them.
An error from an event handler, or from `onError` itself, is logged with
`console.error` (prefix `[AuthKeeper]`); an error from a notification callback
(`onRefreshStart` / `onRefreshSuccess` / `onRefreshError`, the token store's
`onSet` / `onClear`, an async `onUnauthorized`) is emitted as an `error` event
with code `CALLBACK_ERROR` (the original error is its `cause`) and logged when
nobody listens. A synchronous throw from `onUnauthorized` rejects that fetch.

### JWT Decoding

```typescript
// Decode token payload
const payload = auth.decode()
console.log('User ID:', payload?.sub)

// Get specific claim
const userId = auth.getClaim('sub')
const email = auth.getClaim('email')

// Get multiple claims
const { sub, email, exp } = auth.getClaims(['sub', 'email', 'exp'])
```

### Logout

```typescript
// Simple logout
auth.logout()

// Logout with redirect
auth.logout({ redirect: '/login' })

// Sign out every tab of the app (needs `syncTabs`, see below)
auth.logout({ allTabs: true })
```

`logout()` signs out this tab only: it clears the in-memory session and
removes the persisted one, but other open tabs keep their session until they
reload (or until `logout({ allTabs: true })` with `syncTabs`).

### Cross-Tab Sync

With `syncTabs: true` the open tabs of an app share one session:

```typescript
const auth = await createAuthKeeper({
  refreshToken: refreshFn,
  storage: 'localStorage', // storage the tabs share
  syncTabs: true,
})

auth.on('login', (event) => {
  if (event.remote) console.log('Signed in in another tab:', event.sourceTabId)
})

auth.logout() // this tab only
auth.logout({ allTabs: true }) // every tab
```

- A login (`setTokens()`) or refresh in one tab is adopted by the others: they
  update their in-memory session and auto-refresh schedule, and emit the same
  `login` / `refresh` event with `remote: true` and `sourceTabId`, followed by
  a `tab-sync` event. A tab that signed out with a plain `logout()` ignores
  refreshes of its old session, but adopts a new login.
- Only one tab refreshes at a time (a Web Lock, or a lease in localStorage
  where `navigator.locks` is missing). A tab whose refresh waited for another
  tab's refresh uses that result instead of refreshing again with a refresh
  token the other tab has just rotated out (which the server would reject).
- `logout({ allTabs: true })` signs out every tab; the others emit `logout`
  with `reason: 'tab-sync'` and `remote: true`. Plain `logout()` stays local.
- Messages go over a `BroadcastChannel` named after the storage
  (`authkeeper-sync:` + key prefix + key), so apps with different storage
  prefixes keep apart. Without BroadcastChannel, `storage` events on
  localStorage carry them (only with `storage: 'localStorage'`; the message is
  removed right away). Each message carries the sending tab's id, a sequence
  number and the session's generation: a tab ignores its own, repeated and
  outdated messages.
- Sync needs storage the tabs share, in a browser: `'localStorage'`, or
  `'cookie'` / a custom adapter where BroadcastChannel exists (a custom
  adapter's channel is named after its key only). With `'memory'` or
  `'sessionStorage'`, where storage falls back to memory, and during SSR it is
  a no-op. `getOptions().syncTabs` reports whether sync is active;
  `configure({ syncTabs })` turns it on or off.
- `destroy()` closes the channel, removes the listener and gives up or
  releases the refresh lock.

> Messages carry the session (tokens) to the other tabs of the same origin,
> which can read the shared storage anyway.

## 🧩 Framework Adapters

Thin bindings over the same instance; the frameworks are optional peer
dependencies (install the one you use). Every adapter exposes the same state:

```typescript
interface AuthState {
  isAuthenticated: boolean     // access token set and not expired
  accessToken: string | null
  user: TokenPayload | null    // decoded JWT payload (null for opaque tokens)
  expiresAt: Date | null
  error: AuthError | null      // last 'error' event while subscribed
}
```

It updates after `login` (`setTokens()`), `refresh`, `logout` and `error`
events and when the access token expires. `clearTokens()` emits no event, so
use `logout()` to sign out.

**React** (18+): `useSyncExternalStore`, so components re-render only when the
state changes. On the server and during hydration the state is signed out.

```tsx
import { AuthProvider, useAuth } from '@oxog/authkeeper/react'

const auth = await createAuthKeeper({ refreshToken: refreshFn })

function App() {
  return (
    <AuthProvider auth={auth}>
      <Profile />
    </AuthProvider>
  )
}

function Profile() {
  const { isAuthenticated, user, logout } = useAuth() // or useAuth(auth)
  return isAuthenticated ? <button onClick={() => logout()}>{user?.name}</button> : <Login />
}
```

`useAuthKeeper()` returns the instance from `<AuthProvider>`.

`useToken()` and `useUser()` re-render only when their part of the state
changes (a token or the expiry, respectively the access token):

```tsx
import { useToken, useUser } from '@oxog/authkeeper/react'

function Orders() {
  const { isExpired, authFetch } = useToken() // also accessToken, refreshToken, expiresAt
  const { getClaim } = useUser() // also user, claims
  if (isExpired) return <p>Session expired</p>
  // authFetch = auth.createFetch(): adds the Bearer header, refreshes on 401
  return <button onClick={() => authFetch('/api/orders')}>Orders of {getClaim('email')}</button>
}
```

`<RequireAuth>` renders its children only while signed in (and, if given,
with at least one of `roles` and all of `permissions`, from the token's
`roles` / `permissions` claims), else `fallback`. `onUnauthorized(reason)`
(`'unauthenticated'` or `'forbidden'`) is called once each time access is lost,
e.g. to redirect. On the server and during hydration it renders
`loadingFallback` (default: nothing), so protected content never flashes and
the markup hydrates without a mismatch. `withAuth()` wraps a component in it,
forwarding the ref and naming the wrapper `withAuth(Name)`:

```tsx
import { RequireAuth, withAuth } from '@oxog/authkeeper/react'

<RequireAuth
  roles={['admin']}
  fallback={<AccessDenied />}
  loadingFallback={<Spinner />}
  onUnauthorized={(reason) => reason === 'unauthenticated' && navigate('/login')}
>
  <AdminPanel />
</RequireAuth>

const ProtectedSettings = withAuth(Settings, { fallback: <LoginPage /> })
```

These checks only decide what to render: the server must still authorize
every request.

**Vue** (3.2+): read-only refs; stops listening when the component (or effect
scope) is unmounted.

```typescript
import { authKeeperPlugin, useAuth } from '@oxog/authkeeper/vue'

app.use(authKeeperPlugin(auth)) // or provideAuth(auth) in a parent's setup()

// in setup()
const { isAuthenticated, user, logout } = useAuth() // or useAuth(auth)
```

`useToken()` (`accessToken`, `refreshToken`, `isExpired`, `expiresAt` refs and
`authFetch`) and `useUser()` (`user` and `claims` refs, `getClaim(key)`) work
the same way:

```typescript
import { useToken, useUser } from '@oxog/authkeeper/vue'

const { isExpired, authFetch } = useToken()
const { user, getClaim } = useUser()
const roles = computed(() => getClaim('roles') ?? [])
```

Outside a component, call the returned `stop()` when done.

**Svelte** (3, 4 and 5): a readable store, listening to the instance only
while subscribed.

```svelte
<script>
  import { createAuthStore } from '@oxog/authkeeper/svelte'
  const authStore = createAuthStore(auth)
</script>

{#if $authStore.isAuthenticated}
  <button on:click={() => authStore.logout()}>{$authStore.user?.name}</button>
{/if}
```

`createTokenStore(auth)` holds the tokens (`accessToken`, `refreshToken`,
`isExpired`, `expiresAt`) and offers `authFetch`; `createUserStore(auth)` holds
the decoded payload (or `null`) and offers `getClaim(key)`. Each notifies its
subscribers only when its value changes:

```svelte
<script>
  import { createTokenStore, createUserStore } from '@oxog/authkeeper/svelte'
  const tokens = createTokenStore(auth)
  const user = createUserStore(auth)
</script>

{#if $tokens.isExpired}<p>Session expired</p>{/if}
<button on:click={() => tokens.authFetch('/api/orders')}>
  Orders of {$user?.email ?? 'nobody'}
</button>
```

Every adapter also offers `setTokens(tokens)`, `logout(options?)` and
`refresh()`.

## 🔌 Custom Plugins

Create your own plugins to extend functionality:

```typescript
import type { Plugin, AuthKeeper } from '@oxog/authkeeper'

const myPlugin: Plugin = {
  name: 'my-plugin',
  version: '1.0.0',
  type: 'optional',

  install(kernel: AuthKeeper) {
    // Plugin initialization
    return {
      // Public API
      myMethod() {
        // Your logic
      },
    }
  },

  uninstall() {
    // Cleanup
  },
}

// Register custom plugin (rejects if install() fails; the failure is also
// emitted as an 'error' event with context 'plugin')
await auth.register(myPlugin)
```

## 🧪 Testing

AuthKeeper has comprehensive test coverage:

```bash
# Run tests once
npm test

# Run with coverage (100% thresholds are enforced)
npm run test:coverage

# Watch mode
npm run test:watch

# Lint + typecheck + coverage
npm run check

# Verify the packed package (ESM, CJS, TypeScript NodeNext)
npm run test:package
```

See [docs/testing/TESTING.md](docs/testing/TESTING.md) for detailed testing documentation.

## 📖 API Reference

### AuthKeeper Interface

```typescript
interface AuthKeeper {
  // Lifecycle
  init(): Promise<void>
  destroy(): void

  // Token Management
  setTokens(tokens: TokenSet): void
  getAccessToken(): string | null
  getRefreshToken(): string | null
  clearTokens(): void

  // Auth State
  isAuthenticated(): boolean
  isExpired(): boolean
  getExpiresAt(): Date | null
  getTimeUntilExpiry(): number | null

  // Token Decoding
  decode<T = TokenPayload>(): T | null
  getClaim<K extends keyof TokenPayload>(key: K): TokenPayload[K] | undefined
  getClaims<K extends keyof TokenPayload>(keys: K[]): Pick<TokenPayload, K>

  // Refresh
  refresh(): Promise<TokenSet>
  scheduleRefresh(): void
  cancelScheduledRefresh(): void

  // Logout
  logout(options?: LogoutOptions): void

  // Fetch
  createFetch(options?: FetchInterceptorOptions): AuthFetch
  wrapFetch(fetch: typeof globalThis.fetch): void

  // Plugins
  register(plugin: Plugin): Promise<void>
  unregister(pluginName: string): Promise<void>
  getPlugin<P extends Plugin>(name: string): P | undefined
  listPlugins(): PluginInfo[]

  // Events
  emit(event: AuthEvent): void
  on<E extends EventType>(eventType: E, handler: EventHandler<E>): Unsubscribe
  off<E extends EventType>(eventType: E, handler: EventHandler<E>): void

  // Configuration
  configure(options: Partial<KernelOptions>): void
  getOptions(): KernelOptions
}
```

### Configuration Options

```typescript
interface KernelOptions {
  // Required
  refreshToken: RefreshTokenFn

  // Optional
  autoRefresh?: boolean // Default: true
  refreshThreshold?: number // Default: 60 (seconds)
  storage?: StorageType | StorageAdapter // Default: 'memory'
  plugins?: Plugin[]
  onError?: (error: AuthError) => void
  syncTabs?: boolean // Default: false. Share the session between tabs (see Cross-Tab Sync)
}
```

## 🏗️ Architecture

```
src/
├── factory.ts              # Factory function
├── kernel/
│   ├── kernel.ts          # Main kernel
│   ├── event-bus.ts       # Event system
│   ├── plugin-registry.ts # Plugin management
│   └── tab-sync.ts        # Cross-tab messaging and refresh lock
├── plugins/core/
│   ├── token-store.ts     # Token state management
│   ├── token-decoder.ts   # JWT decoding
│   ├── refresh-engine.ts  # Auto-refresh logic
│   ├── fetch-interceptor.ts # HTTP interception
│   ├── storage-memory.ts  # In-memory storage
│   └── storage-web.ts     # localStorage / sessionStorage / cookie storage
└── utils/
    ├── base64.ts          # Base64URL encoding
    ├── cookie.ts          # Cookie utilities
    ├── crypto.ts          # Crypto utilities
    ├── jwt.ts             # JWT parsing
    ├── storage.ts         # Storage helpers
    └── time.ts            # Time utilities
```

## 🤝 Contributing

Contributions are welcome! Please read our contributing guidelines first.

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/amazing-feature`)
3. Write tests for your changes
4. Ensure all tests pass (`npm test`)
5. Commit your changes (`git commit -m 'Add amazing feature'`)
6. Push to the branch (`git push origin feature/amazing-feature`)
7. Open a Pull Request

## 📄 License

MIT © Ersin KOÇ

## 🔗 Links

- [Documentation](./docs)
- [Testing Guide](./docs/testing/TESTING.md)
- [Test Report](./docs/testing/TEST_REPORT.md)
- [Changelog](./CHANGELOG.md)
- [Issues](https://github.com/ersinkoc/AuthKeeper/issues)

## 💡 Inspiration

AuthKeeper is inspired by:
- [axios-auth-refresh](https://github.com/Flyrell/axios-auth-refresh) - Token refresh pattern
- [oidc-client-ts](https://github.com/authts/oidc-client-ts) - OAuth/OIDC client architecture
- [Keycloak JS](https://www.keycloak.org/) - Authentication library design

---

**Built with ❤️ using TypeScript and Vitest**
