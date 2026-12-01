import { motion } from 'framer-motion'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { CodeBlock } from '@/components/code/CodeBlock'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CheckCircle2, Code2 } from 'lucide-react'

const basicExample = `import { createAuthKeeper } from '@oxog/authkeeper'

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
  refreshThreshold: 60,
})

// Set tokens
auth.setTokens({
  accessToken: 'your-access-token',
  refreshToken: 'your-refresh-token',
  expiresIn: 3600,
})

// Make authenticated requests
const authFetch = auth.createFetch()
const response = await authFetch('/api/protected')
const data = await response.json()`

const eventExample = `import { createAuthKeeper } from '@oxog/authkeeper'

const auth = await createAuthKeeper({
  refreshToken: refreshFn,
})

// Fired by setTokens()
auth.on('login', (event) => {
  console.log('User logged in:', event.tokens)
})

// Fired by logout()
auth.on('logout', (event) => {
  console.log('User logged out:', event.reason)
  window.location.href = '/login'
})

// Fired after a successful refresh (manual, automatic or 401 retry)
auth.on('refresh', (event) => {
  console.log('Tokens refreshed, new expiry:', event.newExpiresAt)
})

// Refresh, storage and plugin-install failures (context 'refresh' | 'storage' | 'plugin')
auth.on('error', (event) => {
  console.error('Auth error:', event.context, event.error.code)
})`

const storageExample = `import { createAuthKeeper, type StorageAdapter } from '@oxog/authkeeper'

// Memory (default): tokens are not persisted and are lost on reload
const auth1 = await createAuthKeeper({
  refreshToken: refreshFn,
})

// sessionStorage / localStorage / cookie: persisted as plain JSON and
// readable by any script on the page; restored by createAuthKeeper()
const auth2 = await createAuthKeeper({
  refreshToken: refreshFn,
  storage: 'sessionStorage',
})

// Custom adapter: a synchronous key/value store
const values = new Map<string, string>()
const customStorage: StorageAdapter = {
  get: (key) => values.get(key) ?? null,
  set: (key, value) => {
    values.set(key, value)
  },
  remove: (key) => {
    values.delete(key)
  },
  clear: () => values.clear(),
}

const auth3 = await createAuthKeeper({
  refreshToken: refreshFn,
  storage: customStorage,
})`

const pluginExample = `import { createAuthKeeper, type AuthKeeper, type Plugin } from '@oxog/authkeeper'

// A plugin is an object (or class instance) with name, version, type and install()
class AnalyticsPlugin implements Plugin {
  name = 'analytics'
  version = '1.0.0'
  type = 'optional' as const
  private unsubscribers: Array<() => void> = []
  events: string[] = []

  install(kernel: AuthKeeper) {
    this.unsubscribers.push(
      kernel.on('login', () => this.track('user_login')),
      kernel.on('logout', () => this.track('user_logout')),
      kernel.on('refresh', () => this.track('token_refresh'))
    )
  }

  uninstall() {
    this.unsubscribers.forEach((unsubscribe) => unsubscribe())
  }

  track(name: string) {
    this.events.push(name)
  }
}

// Plugins passed here are installed when the instance is created
const auth = await createAuthKeeper({
  refreshToken: refreshFn,
  plugins: [new AnalyticsPlugin()],
})

auth.setTokens({ accessToken: 'token', refreshToken: 'refresh', expiresIn: 3600 })

// Event handlers run asynchronously (on the next macrotask)
await new Promise((resolve) => setTimeout(resolve, 0))

// getPlugin() returns the plugin object itself
const analytics = auth.getPlugin<AnalyticsPlugin>('analytics')
console.log(analytics?.events) // ['user_login']`

const examples = [
  {
    id: 'basic',
    title: 'Basic Usage',
    description: 'Get started with AuthKeeper in minutes',
    code: basicExample,
  },
  {
    id: 'events',
    title: 'Event Handling',
    description: 'Subscribe to authentication lifecycle events',
    code: eventExample,
  },
  {
    id: 'storage',
    title: 'Custom Storage',
    description: 'Use different storage adapters or create your own',
    code: storageExample,
  },
  {
    id: 'plugins',
    title: 'Custom Plugins',
    description: 'Extend functionality with custom plugins',
    code: pluginExample,
  },
]

export function Examples() {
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
            <Code2 className="h-10 w-10 text-primary" />
            <h1 className="text-4xl md:text-5xl font-bold">Examples</h1>
          </div>
          <p className="text-xl text-muted-foreground max-w-2xl mx-auto">
            Practical examples to help you get started with AuthKeeper
          </p>
        </motion.div>

        {/* Examples */}
        <div className="space-y-12">
          {examples.map((example, index) => (
            <motion.div
              key={example.id}
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, delay: index * 0.1 }}
            >
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-2xl">
                    <CheckCircle2 className="h-6 w-6 text-green-500" />
                    {example.title}
                  </CardTitle>
                  <CardDescription className="text-base">
                    {example.description}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <CodeBlock
                    code={example.code}
                    language="typescript"
                    filename={`${example.id}.ts`}
                    showLineNumbers
                    showCopyButton
                  />
                </CardContent>
              </Card>
            </motion.div>
          ))}
        </div>

        {/* Framework Examples */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.4 }}
          className="mt-16"
        >
          <h2 className="text-3xl font-bold mb-8 text-center">
            Framework Integration
          </h2>

          <Tabs defaultValue="react" className="w-full">
            <TabsList className="grid w-full grid-cols-3 max-w-md mx-auto">
              <TabsTrigger value="react">React</TabsTrigger>
              <TabsTrigger value="vue">Vue</TabsTrigger>
              <TabsTrigger value="svelte">Svelte</TabsTrigger>
            </TabsList>

            <TabsContent value="react" className="mt-6">
              <Card>
                <CardHeader>
                  <CardTitle>React Integration</CardTitle>
                  <CardDescription>
                    A hook built on the core API (the @oxog/authkeeper/react entry point is a placeholder in this release)
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <CodeBlock
                    code={`import { createAuthKeeper } from '@oxog/authkeeper'
import { useEffect, useState } from 'react'

// Create one instance for the whole app (createAuthKeeper is async)
export const auth = await createAuthKeeper({
  refreshToken: async (token) => {
    const res = await fetch('/api/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: token }),
    })
    if (!res.ok) throw new Error('Refresh failed')
    return res.json()
  },
})

export function useAuth() {
  // Start from the current state (tokens may have been restored from storage)
  const [isAuthenticated, setIsAuthenticated] = useState(() => auth.isAuthenticated())

  useEffect(() => {
    const update = () => setIsAuthenticated(auth.isAuthenticated())
    const unsubscribers = [
      auth.on('login', update),
      auth.on('logout', update),
      auth.on('refresh', update),
    ]
    return () => unsubscribers.forEach((unsubscribe) => unsubscribe())
  }, [])

  return { auth, isAuthenticated }
}`}
                    language="typescript"
                    filename="useAuth.ts"
                  />
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="vue" className="mt-6">
              <Card>
                <CardHeader>
                  <CardTitle>Vue Integration</CardTitle>
                  <CardDescription>
                    A composable built on the core API (the @oxog/authkeeper/vue entry point is a placeholder in this release)
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <CodeBlock
                    code={`import { createAuthKeeper } from '@oxog/authkeeper'
import { ref, onScopeDispose } from 'vue'

// Create one instance for the whole app (createAuthKeeper is async)
export const auth = await createAuthKeeper({
  refreshToken: async (token) => {
    const res = await fetch('/api/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: token }),
    })
    if (!res.ok) throw new Error('Refresh failed')
    return res.json()
  },
})

export function useAuth() {
  const isAuthenticated = ref(auth.isAuthenticated())
  const update = () => {
    isAuthenticated.value = auth.isAuthenticated()
  }

  const unsubscribers = [
    auth.on('login', update),
    auth.on('logout', update),
    auth.on('refresh', update),
  ]
  onScopeDispose(() => unsubscribers.forEach((unsubscribe) => unsubscribe()))

  return { auth, isAuthenticated }
}`}
                    language="typescript"
                    filename="useAuth.ts"
                  />
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="svelte" className="mt-6">
              <Card>
                <CardHeader>
                  <CardTitle>Svelte Integration</CardTitle>
                  <CardDescription>
                    A store built on the core API (the @oxog/authkeeper/svelte entry point is a placeholder in this release)
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <CodeBlock
                    code={`import { createAuthKeeper } from '@oxog/authkeeper'
import { writable } from 'svelte/store'

// createAuthKeeper is async
export const auth = await createAuthKeeper({
  refreshToken: async (token) => {
    const res = await fetch('/api/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: token }),
    })
    if (!res.ok) throw new Error('Refresh failed')
    return res.json()
  },
})

// Start from the current state (tokens may have been restored from storage)
export const isAuthenticated = writable(auth.isAuthenticated())

const update = () => isAuthenticated.set(auth.isAuthenticated())
auth.on('login', update)
auth.on('logout', update)
auth.on('refresh', update)`}
                    language="typescript"
                    filename="auth.ts"
                  />
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
        </motion.div>
      </div>
    </div>
  )
}
