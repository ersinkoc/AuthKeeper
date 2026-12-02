// Runs against the installed package (scripts/check-package.mjs).
import assert from 'node:assert/strict'
import * as root from '@oxog/authkeeper'
import * as plugins from '@oxog/authkeeper/plugins'
import * as react from '@oxog/authkeeper/react'
import * as vue from '@oxog/authkeeper/vue'
import * as svelte from '@oxog/authkeeper/svelte'

// Entry points share one copy of each class (tsup code splitting).
assert.equal(root.TokenStorePlugin, plugins.TokenStorePlugin)
assert.equal(root.RefreshEnginePlugin, plugins.RefreshEnginePlugin)

// Refresh errors are real AuthError instances.
const auth = await root.createAuthKeeper({ refreshToken: async () => ({ accessToken: 'x' }) })
auth.setTokens({ accessToken: 'tok', expiresIn: 3600 })
const err = await auth.refresh().catch((e) => e)
assert.ok(err instanceof root.AuthError)
assert.equal(err.code, 'REFRESH_TOKEN_MISSING')

// wrapFetch() does not recurse into itself.
const realFetch = globalThis.fetch
const seen = []
const base = async (_input, init) => {
  seen.push(new Headers(init?.headers).get('Authorization'))
  return new Response('ok')
}
globalThis.fetch = base
auth.wrapFetch(base)
assert.equal((await fetch('https://api.example.com/')).status, 200)
assert.deepEqual(seen, ['Bearer tok'])
auth.destroy()
assert.equal(globalThis.fetch, base)
globalThis.fetch = realFetch

// Framework adapters load with their (optional peer) frameworks and share the
// core classes: their errors are the same AuthError.
assert.equal(typeof react.useAuth, 'function')
assert.equal(typeof react.AuthProvider, 'function')
assert.equal(typeof vue.useAuth, 'function')
assert.equal(typeof svelte.createAuthStore, 'function')
for (const name of ['useToken', 'useUser', 'RequireAuth', 'withAuth']) {
  assert.equal(typeof react[name], 'function', `react.${name}`)
}
function Panel() {
  return null
}
// forwardRef() works with every supported React major (18 and 19)
const guarded = react.withAuth(Panel, { fallback: null })
assert.equal(guarded.displayName, 'withAuth(Panel)')
assert.equal(guarded.$$typeof, Symbol.for('react.forward_ref'))
const adapterAuth = await root.createAuthKeeper({
  refreshToken: async () => ({ accessToken: 'x' }),
})
const store = svelte.createAuthStore(adapterAuth)
let current
const stop = store.subscribe((value) => (current = value))
assert.equal(current.isAuthenticated, false)
adapterAuth.setTokens({ accessToken: 'tok', expiresIn: 3600 })
await new Promise((resolve) => setTimeout(resolve, 0)) // events are delivered on the next tick
assert.equal(current.isAuthenticated, true)
stop()
const tokenStore = svelte.createTokenStore(adapterAuth)
const userStore = svelte.createUserStore(adapterAuth)
let tokens
const stopTokens = tokenStore.subscribe((value) => (tokens = value))
assert.equal(tokens.accessToken, 'tok')
assert.equal(typeof tokenStore.authFetch, 'function')
stopTokens()
assert.equal(userStore.getClaim('sub'), undefined) // opaque token
const vueAuth = vue.useAuth(adapterAuth)
assert.equal(vueAuth.isAuthenticated.value, true)
vueAuth.stop()
const vueToken = vue.useToken(adapterAuth)
assert.equal(vueToken.accessToken.value, 'tok')
assert.equal(vueToken.isExpired.value, false)
vueToken.stop()
const vueUser = vue.useUser(adapterAuth)
assert.equal(vueUser.user.value, null)
vueUser.stop()
const warn = console.warn
console.warn = () => {} // Vue warns about inject() outside setup()
assert.throws(
  () => vue.injectAuth(),
  (e) => e instanceof root.AuthError,
)
console.warn = warn
adapterAuth.destroy()
console.log('ESM cross-entry ok')
