import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Page } from 'playwright'
import { compile } from 'svelte/compiler'
import { defineConfig, type Plugin } from 'vitest/config'
import { playwright } from '@vitest/browser-playwright'
import type { BrowserCommandContext } from 'vitest/node'

// Real-browser tests (Chromium through Playwright): what happy-dom cannot show,
// such as two real tabs of one browser profile sharing (or not sharing) Web
// Storage and its `storage` events, quota and cookie size limits, the fetch
// interceptor against a local auth server (401 -> refresh -> retry), and the
// React (hydrateRoot included), Vue and Svelte adapters in a real DOM.
// Run with `npm run test:browser` (CI installs Playwright's Chromium). Locally an
// installed Chrome can be used instead of downloading one:
// `PW_CHANNEL=chrome npm run test:browser`.
const channel = process.env.PW_CHANNEL

// ---------------------------------------------------------------------------
// A local auth server (under /__test/auth/) with rotating refresh tokens
// ---------------------------------------------------------------------------

interface Session {
  access: Set<string>
  refreshToken: string | null
  serial: number
  refreshes: number
  /** One entry per /api call: the token it carried and the status it got */
  calls: { token: string | null; status: number; method: string; body: string }[]
}

const sessions = new Map<string, Session>()

function sessionFor(key: string): Session {
  let session = sessions.get(key)
  if (!session) {
    session = { access: new Set(), refreshToken: null, serial: 0, refreshes: 0, calls: [] }
    sessions.set(key, session)
  }
  return session
}

const base64url = (value: string) => Buffer.from(value).toString('base64url')

/** A new token pair for the session; the previous refresh token stops working */
function issue(key: string, ttl: number) {
  const session = sessionFor(key)
  const serial = ++session.serial
  const now = Math.floor(Date.now() / 1000)
  const accessToken = [
    base64url(JSON.stringify({ alg: 'none', typ: 'JWT' })),
    base64url(
      JSON.stringify({ sub: `user-${key}`, serial, roles: ['user'], iat: now, exp: now + ttl }),
    ),
    'signature',
  ].join('.')
  const refreshToken = `refresh-${key}-${serial}`
  session.access.add(accessToken)
  session.refreshToken = refreshToken
  return { accessToken, refreshToken, expiresIn: ttl }
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function json(res: ServerResponse, status: number, value: unknown): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(value))
}

/** The page of a second tab: loads the library from the sources as `window.AK` */
const TAB_PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>tab</title></head>
<body><script type="module">
import * as AK from '/src/index.ts'
window.AK = AK
</script></body></html>`

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const query = url.searchParams
  const key = query.get('key') ?? 'default'
  const delay = Number(query.get('delay') ?? 0)
  if (delay) await new Promise((resolve) => setTimeout(resolve, delay))

  switch (url.pathname) {
    case '/__test/tab': {
      res.setHeader('content-type', 'text/html')
      res.end(TAB_PAGE)
      return
    }
    case '/__test/auth/login': {
      json(res, 200, issue(key, Number(query.get('ttl') ?? 3600)))
      return
    }
    case '/__test/auth/refresh': {
      const session = sessionFor(key)
      const { refreshToken } = JSON.parse((await readBody(req)) || '{}') as {
        refreshToken?: string
      }
      session.refreshes++
      if (!refreshToken || refreshToken !== session.refreshToken) {
        json(res, 401, { error: 'invalid refresh token' })
        return
      }
      json(res, 200, issue(key, Number(query.get('ttl') ?? 3600)))
      return
    }
    case '/__test/auth/revoke': {
      // Server-side expiry of every access token issued so far
      sessionFor(key).access.clear()
      json(res, 200, { ok: true })
      return
    }
    case '/__test/auth/api': {
      const session = sessionFor(key)
      const header = req.headers.authorization ?? null
      const token = header?.startsWith('Bearer ') ? header.slice(7) : null
      const status = token && session.access.has(token) ? 200 : 401
      const body = await readBody(req)
      session.calls.push({ token, status, method: req.method ?? 'GET', body })
      json(
        res,
        status,
        status === 200 ? { ok: true, method: req.method, body } : { error: 'unauthorized' },
      )
      return
    }
    case '/__test/auth/stats': {
      const session = sessionFor(key)
      json(res, 200, { refreshes: session.refreshes, calls: session.calls })
      return
    }
    default:
      json(res, 404, { error: 'not found' })
  }
}

const testServer: Plugin = {
  name: 'authkeeper-test-endpoints',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if (!req.url?.startsWith('/__test/')) return next()
      handle(req, res).catch((error: unknown) => {
        if (!res.headersSent) json(res, 500, { error: String(error) })
      })
    })
  },
}

// Svelte components of the adapter tests, compiled with the installed compiler
// (no Svelte Vite plugin needed for these few files)
const svelte: Plugin = {
  name: 'authkeeper-test-svelte',
  transform(code, id) {
    if (!id.endsWith('.svelte')) return null
    const result = compile(code, { filename: id, generate: 'client', css: 'injected' })
    return { code: result.js.code, map: result.js.map }
  },
}

// ---------------------------------------------------------------------------
// Second tabs: more pages of the same browser context (same origin, so the
// same localStorage; each page its own sessionStorage)
// ---------------------------------------------------------------------------

const tabs = new Map<string, Page>()
let tabSerial = 0

export default defineConfig({
  plugins: [testServer, svelte],
  // Pre-bundled up front: discovering them during the first run reloads the page
  optimizeDeps: {
    include: [
      'react',
      'react/jsx-dev-runtime',
      'react-dom',
      'react-dom/client',
      'react-dom/server',
      'vue',
      'svelte',
      'svelte/internal/client',
      'svelte/internal/disclose-version',
      'svelte/internal/flags/legacy',
      'svelte/internal/init-operations',
    ],
  },
  // Vue's esm-bundler build expects its feature flags to be defined
  define: {
    __VUE_OPTIONS_API__: 'true',
    __VUE_PROD_DEVTOOLS__: 'false',
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
  },
  test: {
    include: ['tests/browser/**/*.browser.{ts,tsx}'],
    testTimeout: 30000,
    // The test files share one origin, hence one localStorage
    fileParallelism: false,
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(channel ? { launchOptions: { channel } } : {}),
      viewport: { width: 800, height: 600 },
      screenshotFailures: false,
      commands: {
        /** Opens a new tab (page) on the test server with the library loaded as `window.AK`. */
        async openTab(context: BrowserCommandContext) {
          const page = await context.page.context().newPage()
          await page.goto(new URL('/__test/tab', context.page.url()).href)
          await page.waitForFunction(() => 'AK' in window)
          const id = `tab-${++tabSerial}`
          tabs.set(id, page)
          return id
        },
        /**
         * Runs `body` (the body of an async function, as source) in the tab and
         * returns its JSON-serializable result.
         */
        async tabRun(_context: BrowserCommandContext, id: string, body: string) {
          const page = tabs.get(id)
          if (!page) throw new Error(`No tab ${id}`)
          return page.evaluate(`(async () => { ${body} })()`)
        },
        async closeTab(_context: BrowserCommandContext, id: string) {
          await tabs.get(id)?.close()
          tabs.delete(id)
        },
      },
      instances: [{ browser: 'chromium' }],
    },
  },
})
