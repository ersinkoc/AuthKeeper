// Runs against the installed package (scripts/check-package.mjs).
const assert = require('node:assert/strict');
const root = require('@oxog/authkeeper');
const plugins = require('@oxog/authkeeper/plugins');
const pkg = require('@oxog/authkeeper/package.json');

assert.equal(root.TokenStorePlugin, plugins.TokenStorePlugin);
assert.equal(typeof root.parseCookies, 'function');
assert.equal(typeof root.WebStorageAdapter, 'function');
assert.match(pkg.version, /^\d+\.\d+\.\d+/);
// CommonJS builds of the adapters load their frameworks with require()
assert.equal(typeof require('@oxog/authkeeper/react').useAuth, 'function');
assert.equal(typeof require('@oxog/authkeeper/vue').useAuth, 'function');
assert.equal(typeof require('@oxog/authkeeper/svelte').createAuthStore, 'function');

(async () => {
  const auth = await root.createAuthKeeper({ refreshToken: async () => ({ accessToken: 'x' }) });
  auth.setTokens({ accessToken: 'tok', expiresIn: 3600 });
  const err = await auth.refresh().catch((e) => e);
  assert.ok(err instanceof root.AuthError);
  auth.destroy();
  console.log('CJS cross-entry ok');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
