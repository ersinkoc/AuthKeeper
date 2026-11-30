// Runs against the installed package (scripts/check-package.mjs).
import assert from 'node:assert/strict';
import * as root from '@oxog/authkeeper';
import * as plugins from '@oxog/authkeeper/plugins';
import * as react from '@oxog/authkeeper/react';
import * as vue from '@oxog/authkeeper/vue';
import * as svelte from '@oxog/authkeeper/svelte';

// Entry points share one copy of each class (tsup code splitting).
assert.equal(root.TokenStorePlugin, plugins.TokenStorePlugin);
assert.equal(root.RefreshEnginePlugin, plugins.RefreshEnginePlugin);

// Refresh errors are real AuthError instances.
const auth = await root.createAuthKeeper({ refreshToken: async () => ({ accessToken: 'x' }) });
auth.setTokens({ accessToken: 'tok', expiresIn: 3600 });
const err = await auth.refresh().catch((e) => e);
assert.ok(err instanceof root.AuthError);
assert.equal(err.code, 'REFRESH_TOKEN_MISSING');

// wrapFetch() does not recurse into itself.
const realFetch = globalThis.fetch;
const seen = [];
const base = async (_input, init) => {
  seen.push(new Headers(init?.headers).get('Authorization'));
  return new Response('ok');
};
globalThis.fetch = base;
auth.wrapFetch(base);
assert.equal((await fetch('https://api.example.com/')).status, 200);
assert.deepEqual(seen, ['Bearer tok']);
auth.destroy();
assert.equal(globalThis.fetch, base);
globalThis.fetch = realFetch;

// Framework adapter entry points are placeholders in this release.
assert.equal(react.__REACT_ADAPTER_PLACEHOLDER__, true);
assert.equal(vue.__VUE_ADAPTER_PLACEHOLDER__, true);
assert.equal(svelte.__SVELTE_ADAPTER_PLACEHOLDER__, true);
console.log('ESM cross-entry ok');
