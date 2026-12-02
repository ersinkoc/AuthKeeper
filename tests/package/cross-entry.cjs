// Runs against the installed package (scripts/check-package.mjs).
const assert = require('node:assert/strict')
const root = require('@oxog/authkeeper')
const plugins = require('@oxog/authkeeper/plugins')
const pkg = require('@oxog/authkeeper/package.json')

assert.equal(root.TokenStorePlugin, plugins.TokenStorePlugin)
assert.equal(typeof root.parseCookies, 'function')
assert.equal(typeof root.WebStorageAdapter, 'function')
assert.match(pkg.version, /^\d+\.\d+\.\d+/)
// CommonJS builds of the adapters load their frameworks with require()
const react = require('@oxog/authkeeper/react')
const vue = require('@oxog/authkeeper/vue')
const svelte = require('@oxog/authkeeper/svelte')
for (const name of ['useAuth', 'useToken', 'useUser', 'RequireAuth', 'withAuth']) {
  assert.equal(typeof react[name], 'function', `react.${name}`)
}
assert.equal(react.withAuth(function Panel() {}).displayName, 'withAuth(Panel)')
for (const name of ['useAuth', 'useToken', 'useUser']) {
  assert.equal(typeof vue[name], 'function', `vue.${name}`)
}
for (const name of ['createAuthStore', 'createTokenStore', 'createUserStore']) {
  assert.equal(typeof svelte[name], 'function', `svelte.${name}`)
}
;(async () => {
  const auth = await root.createAuthKeeper({ refreshToken: async () => ({ accessToken: 'x' }) })
  auth.setTokens({ accessToken: 'tok', expiresIn: 3600 })
  const err = await auth.refresh().catch((e) => e)
  assert.ok(err instanceof root.AuthError)
  auth.destroy()
  console.log('CJS cross-entry ok')
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
