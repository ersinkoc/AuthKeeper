import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { CheckCircle2, Book, Rocket } from 'lucide-react'

interface ContentItem {
  title: string
  description?: string
  code?: string
}

interface Section {
  id: string
  title: string
  icon: typeof Book
  content: ContentItem[]
}

const sections: Section[] = [
  {
    id: 'getting-started',
    title: 'Getting Started',
    icon: Rocket,
    content: [
      {
        title: 'Installation',
        code: `npm install @oxog/authkeeper`
      },
      {
        title: 'Basic Setup',
        description: 'createAuthKeeper() installs the core plugins and initializes the instance; it resolves once the instance is ready (no separate init() call is needed).',
        code: `import { createAuthKeeper } from '@oxog/authkeeper'

const auth = await createAuthKeeper({
  // Called with the current refresh token; must resolve to a TokenSet
  refreshToken: async (refreshToken) => {
    const response = await fetch('/api/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    })
    if (!response.ok) throw new Error('Refresh failed')
    return response.json()
  },
})

auth.setTokens({
  accessToken: 'your-access-token',
  refreshToken: 'your-refresh-token',
  expiresIn: 3600, // seconds
})`
      }
    ]
  },
  {
    id: 'core-concepts',
    title: 'Core Concepts',
    icon: Book,
    content: [
      {
        title: 'Micro-Kernel Architecture',
        description: 'AuthKeeper uses a micro-kernel plugin architecture where the core kernel provides minimal functionality and plugins extend it with specific features.'
      },
      {
        title: 'Plugin System',
        description: 'createAuthKeeper() registers four core plugins: token-store, token-decoder, refresh-engine and fetch-interceptor. Additional plugins can be passed with the plugins option or added with register().'
      },
      {
        title: 'Token Expiry',
        description: 'The expiry comes from expiresAt (Unix seconds) or expiresIn (seconds from now). If neither is given, the JWT exp claim of the access token is used; opaque tokens without an expiry never expire client-side. Tokens are decoded, never verified: signature checks belong on your server.'
      },
      {
        title: 'Automatic Refresh',
        description: 'With autoRefresh (default true) a refresh is scheduled refreshThreshold seconds (default 60) before expiry, also for tokens that live for months. clearTokens(), logout() and destroy() cancel it. Concurrent refresh() calls share one request; failures are retried 3 times with exponential backoff (1 s, 2 s, 4 s) and then reported as an error event with code REFRESH_FAILED. A refresh that finishes after logout() or after a login with different tokens is discarded.'
      },
      {
        title: 'Token Storage',
        description: 'Tokens are kept in memory by default and are not persisted. storage: \'localStorage\', \'sessionStorage\' or \'cookie\' persists them so they survive a reload (restored by createAuthKeeper(), removed by logout() and clearTokens(), kept by destroy()). Unavailable storage falls back to memory. Cookies are written with Secure; SameSite=Strict; Path=/ and cannot be HttpOnly because they are set from JavaScript. Tokens are stored as plain JSON (not encrypted): anything persisted is readable by any script on the page, so prefer memory storage plus an HttpOnly refresh cookie set by your server where possible.',
        code: `const auth = await createAuthKeeper({
  refreshToken: refreshFn,
  storage: 'sessionStorage', // 'memory' (default) | 'localStorage' | 'sessionStorage' | 'cookie' | StorageAdapter
})`
      },
      {
        title: 'Fetch Interception',
        description: 'createFetch() adds the Authorization header and, on a 401, refreshes the tokens and retries once (maxRetries). Without includeUrls the token is sent to every URL, so restrict it whenever the app talks to third parties. A RegExp is tested against the full URL; a string matches if it appears in the URL before the query string or fragment.',
        code: `const authFetch = auth.createFetch({
  includeUrls: [/^https:\\/\\/api\\.example\\.com\\//],
  excludeUrls: ['/public/'],
})

const response = await authFetch('https://api.example.com/users')`
      },
      {
        title: 'PKCE Helpers',
        description: 'generateCodeVerifier() and generateCodeChallenge() (S256, via crypto.subtle) are exported as utilities. AuthKeeper does not implement an OAuth2 redirect or callback flow; build it with these helpers if you need one.',
        code: `import { generateCodeVerifier, generateCodeChallenge } from '@oxog/authkeeper'

const verifier = generateCodeVerifier() // 64 chars (43-128 allowed)
const challenge = await generateCodeChallenge(verifier)`
      },
    ]
  }
]

export function Docs() {
  return (
    <div className="min-h-screen py-12">
      <div className="container mx-auto px-4 max-w-4xl space-y-12">
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <Book className="h-8 w-8 text-primary" />
            <h1 className="text-4xl md:text-5xl font-bold">Documentation</h1>
          </div>
          <p className="text-xl text-muted-foreground">Everything you need to know about AuthKeeper</p>
        </div>

        {sections.map((section) => {
          const Icon = section.icon
          return (
            <section key={section.id} id={section.id}>
              <div className="flex items-center gap-3 mb-6">
                <Icon className="h-6 w-6 text-primary" />
                <h2 className="text-3xl font-bold">{section.title}</h2>
              </div>
              <div className="space-y-6">
                {section.content.map((item, idx) => (
                  <Card key={idx}>
                    <CardHeader>
                      <CardTitle className="flex items-center gap-2">
                        <CheckCircle2 className="h-5 w-5 text-green-500" />
                        {item.title}
                      </CardTitle>
                      {item.description && <CardDescription className="text-base">{item.description}</CardDescription>}
                    </CardHeader>
                    {item.code && (
                      <CardContent>
                        <pre className="text-sm overflow-x-auto">
                          <code className="font-mono">{item.code}</code>
                        </pre>
                      </CardContent>
                    )}
                  </Card>
                ))}
              </div>
            </section>
          )
        })}
      </div>
    </div>
  )
}
