import { motion } from 'framer-motion'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { CodeBlock } from '@/components/code/CodeBlock'
import { Book, Code2, Settings } from 'lucide-react'

const apiMethods = [
  {
    category: 'Lifecycle',
    icon: Settings,
    methods: [
      {
        name: 'createAuthKeeper()',
        description: 'Create an instance with the core plugins installed and initialized. Persisted tokens (if a persistent storage is configured) are restored and auto-refresh resumes. init() is called for you and is a no-op afterwards.',
        signature: 'createAuthKeeper(options: KernelOptions): Promise<AuthKeeper>',
        example: `import { createAuthKeeper } from '@oxog/authkeeper'

const auth = await createAuthKeeper({
  refreshToken: refreshFn,
  autoRefresh: true, // default
  refreshThreshold: 60, // default, seconds before expiry
})`,
      },
      {
        name: 'destroy()',
        description: 'Cancel scheduled refreshes, remove event handlers, restore a wrapped fetch and uninstall plugins. Persisted tokens are kept (use logout() to remove them).',
        signature: 'destroy(): void',
        example: `auth.destroy()`,
      },
    ],
  },
  {
    category: 'Token Management',
    icon: Code2,
    methods: [
      {
        name: 'setTokens()',
        description: 'Store tokens, emit a login event and schedule auto-refresh. Throws AuthError TOKEN_INVALID for an empty access token. Without expiresIn / expiresAt the JWT exp claim is used.',
        signature: 'setTokens(tokens: TokenSet): void',
        example: `auth.setTokens({
  accessToken: 'your-access-token',
  refreshToken: 'your-refresh-token',
  expiresIn: 3600 // seconds
})`,
      },
      {
        name: 'getAccessToken()',
        description: 'Get the current access token',
        signature: 'getAccessToken(): string | null',
        example: `const token = auth.getAccessToken()`,
      },
      {
        name: 'getRefreshToken()',
        description: 'Get the current refresh token',
        signature: 'getRefreshToken(): string | null',
        example: `const refreshToken = auth.getRefreshToken()`,
      },
      {
        name: 'clearTokens()',
        description: 'Clear all tokens (also from persistent storage) and cancel the scheduled refresh. Does not emit an event; use logout() for that.',
        signature: 'clearTokens(): void',
        example: `auth.clearTokens()`,
      },
    ],
  },
  {
    category: 'Auth State',
    icon: Book,
    methods: [
      {
        name: 'isAuthenticated()',
        description: 'True when an access token is set and not expired',
        signature: 'isAuthenticated(): boolean',
        example: `if (auth.isAuthenticated()) {
  console.log('User is logged in')
}`,
      },
      {
        name: 'isExpired()',
        description: 'Check if token is expired',
        signature: 'isExpired(): boolean',
        example: `if (auth.isExpired()) {
  console.log('Token expired')
}`,
      },
      {
        name: 'getExpiresAt()',
        description: 'Get token expiration date',
        signature: 'getExpiresAt(): Date | null',
        example: `const expiresAt = auth.getExpiresAt()
console.log('Expires at:', expiresAt)`,
      },
      {
        name: 'getTimeUntilExpiry()',
        description: 'Get milliseconds until expiration',
        signature: 'getTimeUntilExpiry(): number | null',
        example: `const ms = auth.getTimeUntilExpiry()
console.log('Time until expiry:', ms)`,
      },
    ],
  },
  {
    category: 'Token Refresh',
    icon: Code2,
    methods: [
      {
        name: 'refresh()',
        description: 'Call your refreshToken function with the current refresh token. Concurrent calls share one request; failures are retried 3 times with exponential backoff, then rejected with AuthError REFRESH_FAILED (REFRESH_TOKEN_MISSING when no refresh token is set).',
        signature: 'refresh(): Promise<TokenSet>',
        example: `try {
  const newTokens = await auth.refresh()
  console.log('Refreshed:', newTokens)
} catch (error) {
  console.error('Refresh failed:', error)
}`,
      },
      {
        name: 'scheduleRefresh()',
        description: 'Schedule a refresh refreshThreshold seconds before expiry (no-op when autoRefresh is false)',
        signature: 'scheduleRefresh(): void',
        example: `auth.scheduleRefresh()`,
      },
      {
        name: 'cancelScheduledRefresh()',
        description: 'Cancel scheduled refresh',
        signature: 'cancelScheduledRefresh(): void',
        example: `auth.cancelScheduledRefresh()`,
      },
    ],
  },
  {
    category: 'Events',
    icon: Book,
    methods: [
      {
        name: 'on()',
        description: 'Subscribe to events. Emitted events: login (setTokens), logout, refresh and error (context: refresh, storage or plugin). Handlers run asynchronously (setTimeout 0), not inside the emitting call. The expired, storage-change and tab-sync types exist but are not emitted in this release.',
        signature: 'on<E extends EventType>(eventType: E, handler: EventHandler<E>): Unsubscribe',
        example: `const unsubscribe = auth.on('login', (event) => {
  console.log('User logged in:', event.tokens)
})

// Later: unsubscribe()`,
      },
      {
        name: 'off()',
        description: 'Unsubscribe from events',
        signature: 'off<E extends EventType>(eventType: E, handler: EventHandler<E>): void',
        example: `const handler = (event: LogoutEvent) => console.log(event.reason)
auth.on('logout', handler)
auth.off('logout', handler)`,
      },
      {
        name: 'emit()',
        description: 'Emit one of the built-in event types to all subscribers',
        signature: 'emit(event: AuthEvent): void',
        example: `auth.emit({
  type: 'logout',
  reason: 'expired',
  timestamp: Date.now(),
})`,
      },
    ],
  },
  {
    category: 'Token Decoding',
    icon: Code2,
    methods: [
      {
        name: 'decode()',
        description: 'Decode the access token payload (no signature verification). Returns null for opaque tokens.',
        signature: 'decode<T = TokenPayload>(): T | null',
        example: `const payload = auth.decode()
console.log('User ID:', payload?.sub)`,
      },
      {
        name: 'getClaim() / getClaims()',
        description: 'Read one or several claims from the access token payload',
        signature: 'getClaim<K extends keyof TokenPayload>(key: K): TokenPayload[K] | undefined',
        example: `const email = auth.getClaim('email')
const { sub, exp } = auth.getClaims(['sub', 'exp'])`,
      },
    ],
  },
  {
    category: 'Logout & Fetch',
    icon: Settings,
    methods: [
      {
        name: 'logout()',
        description: 'Cancel scheduled refreshes, clear tokens (also from persistent storage) and emit a logout event with reason manual. redirect sets window.location.href.',
        signature: 'logout(options?: LogoutOptions): void',
        example: `auth.logout()

auth.logout({ redirect: '/login' })`,
      },
      {
        name: 'createFetch()',
        description: 'Create a fetch function that adds the Authorization header and refreshes + retries on 401. Without includeUrls the token is sent to every URL.',
        signature: 'createFetch(options?: FetchInterceptorOptions): AuthFetch',
        example: `const authFetch = auth.createFetch({
  headerName: 'Authorization', // default
  headerPrefix: 'Bearer ', // default
  includeUrls: [/^https:\\/\\/api\\.example\\.com\\//],
  retry401: true, // default
  maxRetries: 1, // default
  onUnauthorized: (response) => console.warn('401 from', response.url),
})`,
      },
      {
        name: 'wrapFetch()',
        description: 'Replace globalThis.fetch with an authenticated fetch (default createFetch() options). destroy() restores the original.',
        signature: 'wrapFetch(fetch: typeof globalThis.fetch): void',
        example: `auth.wrapFetch(globalThis.fetch)`,
      },
    ],
  },
  {
    category: 'Plugins & Configuration',
    icon: Settings,
    methods: [
      {
        name: 'register()',
        description: 'Register and install a plugin (the plugins option does the same at creation time). Rejects if install() fails; the failure is also emitted as an error event with context plugin.',
        signature: 'register(plugin: Plugin): Promise<void>',
        example: `await auth.register({
  name: 'logger',
  version: '1.0.0',
  type: 'optional',
  install(kernel) {
    kernel.on('refresh', () => console.log('refreshed'))
  },
})`,
      },
      {
        name: 'getPlugin() / listPlugins()',
        description: 'Get a registered plugin object by name, or list all plugins',
        signature: 'getPlugin<P extends Plugin>(name: string): P | undefined',
        example: `console.log(auth.listPlugins().map((p) => p.name))
// ['token-store', 'token-decoder', 'refresh-engine', 'fetch-interceptor']`,
      },
      {
        name: 'configure()',
        description: 'Update options at runtime (refreshThreshold is applied to the refresh engine)',
        signature: 'configure(options: Partial<KernelOptions>): void',
        example: `auth.configure({ refreshThreshold: 120 })`,
      },
    ],
  },
]

export function API() {
  return (
    <div className="min-h-screen py-12">
      <div className="container mx-auto px-4 max-w-6xl">
        {/* Header */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5 }}
          className="mb-12 text-center"
        >
          <div className="flex items-center justify-center gap-2 mb-4">
            <Book className="h-10 w-10 text-primary" />
            <h1 className="text-4xl md:text-5xl font-bold">API Reference</h1>
          </div>
          <p className="text-xl text-muted-foreground max-w-2xl mx-auto">
            Reference for the AuthKeeper instance returned by createAuthKeeper()
          </p>
        </motion.div>

        {/* API Methods */}
        <div className="space-y-12">
          {apiMethods.map((category, categoryIndex) => {
            const Icon = category.icon
            return (
              <motion.div
                key={category.category}
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, delay: categoryIndex * 0.1 }}
              >
                <div className="flex items-center gap-3 mb-6">
                  <Icon className="h-6 w-6 text-primary" />
                  <h2 className="text-3xl font-bold">{category.category}</h2>
                </div>

                <div className="space-y-6">
                  {category.methods.map((method, methodIndex) => (
                    <Card key={method.name}>
                      <CardHeader>
                        <CardTitle className="font-mono text-xl">
                          {method.name}
                        </CardTitle>
                        <CardDescription className="text-base">
                          {method.description}
                        </CardDescription>
                      </CardHeader>
                      <CardContent className="space-y-4">
                        <div>
                          <h4 className="text-sm font-semibold mb-2 text-muted-foreground">
                            Signature
                          </h4>
                          <code className="text-sm bg-secondary px-2 py-1 rounded font-mono">
                            {method.signature}
                          </code>
                        </div>

                        <div>
                          <h4 className="text-sm font-semibold mb-2 text-muted-foreground">
                            Example
                          </h4>
                          <CodeBlock
                            code={method.example}
                            language="typescript"
                            showLineNumbers={false}
                            showCopyButton
                          />
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              </motion.div>
            )
          })}
        </div>

        {/* Types Reference */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.5 }}
          className="mt-16"
        >
          <h2 className="text-3xl font-bold mb-6">Type Definitions</h2>
          <Card>
            <CardHeader>
              <CardTitle>Core Types</CardTitle>
              <CardDescription>
                TypeScript type definitions for AuthKeeper
              </CardDescription>
            </CardHeader>
            <CardContent>
              <CodeBlock
                code={`interface TokenSet {
  accessToken: string
  refreshToken?: string
  expiresIn?: number // seconds from now
  expiresAt?: number // Unix timestamp (seconds)
  tokenType?: string // default 'Bearer'
}

interface KernelOptions {
  refreshToken: RefreshTokenFn
  storage?: StorageType | StorageAdapter // default 'memory'
  autoRefresh?: boolean // default true
  refreshThreshold?: number // seconds, default 60
  syncTabs?: boolean // reserved, not implemented yet (getOptions() reports false)
  onError?: (error: AuthError) => void
  plugins?: Plugin[]
}

type RefreshTokenFn = (refreshToken: string) => Promise<TokenSet>

type StorageType = 'memory' | 'localStorage' | 'sessionStorage' | 'cookie'

interface StorageAdapter {
  get(key: string): string | null
  set(key: string, value: string): void
  remove(key: string): void
  clear(): void
}

interface Plugin {
  name: string
  version: string
  type: 'core' | 'optional'
  install(kernel: AuthKeeper): any
  uninstall?(): void | Promise<void>
}

type EventType =
  | 'login'
  | 'logout'
  | 'refresh'
  | 'error'
  | 'expired' // declared, not emitted yet
  | 'storage-change' // declared, not emitted yet
  | 'tab-sync' // declared, not emitted yet

class AuthError extends Error {
  code: AuthErrorCode // e.g. 'TOKEN_INVALID' | 'REFRESH_FAILED' | 'STORAGE_ERROR'
  context?: Record<string, unknown>
  cause?: Error
}`}
                language="typescript"
                showLineNumbers
                showCopyButton
              />
            </CardContent>
          </Card>
        </motion.div>
      </div>
    </div>
  )
}
