/**
 * The fetch interceptor with the browser's own fetch against a local auth
 * server: 401 -> refresh -> retry, concurrent requests sharing one refresh,
 * request bodies sent again on retry, and the wrapped global fetch.
 * Run with `npm run test:browser`.
 */
import { afterEach, describe, expect, test, vi } from 'vitest'
import { create, destroyAll, login, refresher, stats, uniqueKey } from './harness'

const nativeFetch = window.fetch

afterEach(() => {
  destroyAll()
  window.fetch = nativeFetch
  vi.restoreAllMocks()
})

async function signedIn(key: string) {
  const auth = await create({ refreshToken: refresher(key) })
  auth.setTokens(await login(key))
  return auth
}

const revoke = (key: string) => fetch(`/__test/auth/revoke?key=${key}`, { method: 'POST' })

describe('fetch interceptor against a real server', () => {
  test('a 401 refreshes the tokens and retries the request with the new access token', async () => {
    const key = uniqueKey('retry')
    const auth = await signedIn(key)
    const authFetch = auth.createFetch()
    const before = auth.getAccessToken()

    expect((await authFetch(`/__test/auth/api?key=${key}`)).status).toBe(200)
    await revoke(key)
    const response = await authFetch(`/__test/auth/api?key=${key}`)
    expect(response.status).toBe(200)
    expect(auth.getAccessToken()).not.toBe(before)

    const { refreshes, calls } = await stats(key)
    expect(refreshes).toBe(1)
    expect(calls.map((call) => [call.token === before, call.status])).toEqual([
      [true, 200],
      [true, 401],
      [false, 200],
    ])
    expect(calls[2].token).toBe(auth.getAccessToken())
  })

  test('concurrent 401s share one refresh, and every request is retried once', async () => {
    const key = uniqueKey('concurrent')
    const auth = await signedIn(key)
    const authFetch = auth.createFetch()
    await revoke(key)

    const responses = await Promise.all(
      Array.from({ length: 5 }, (_, i) => authFetch(`/__test/auth/api?key=${key}&n=${i}`)),
    )
    expect(responses.map((response) => response.status)).toEqual([200, 200, 200, 200, 200])
    const { refreshes, calls } = await stats(key)
    expect(refreshes).toBe(1)
    expect(calls.filter((call) => call.status === 401)).toHaveLength(5)
    expect(calls.filter((call) => call.status === 200)).toHaveLength(5)
  })

  test('request bodies are sent again on the retry (Request objects and init bodies)', async () => {
    const key = uniqueKey('body')
    const auth = await signedIn(key)
    const authFetch = auth.createFetch()

    await revoke(key)
    const request = new Request(`/__test/auth/api?key=${key}`, {
      method: 'POST',
      body: JSON.stringify({ order: 1 }),
      headers: { 'content-type': 'application/json' },
    })
    const fromRequest = (await (await authFetch(request)).json()) as { body: string }
    expect(fromRequest.body).toBe('{"order":1}')

    await revoke(key)
    const fromInit = await authFetch(`/__test/auth/api?key=${key}`, {
      method: 'PUT',
      body: new Blob(['blob body']),
    })
    expect(((await fromInit.json()) as { body: string; method: string }).body).toBe('blob body')

    const { calls } = await stats(key)
    expect(calls.map((call) => [call.method, call.status, call.body])).toEqual([
      ['POST', 401, '{"order":1}'],
      ['POST', 200, '{"order":1}'],
      ['PUT', 401, 'blob body'],
      ['PUT', 200, 'blob body'],
    ])
  })

  test('a failed refresh hands back the 401 response', async () => {
    const key = uniqueKey('fail')
    const auth = await create({
      refreshToken: () => Promise.reject(new Error('refresh endpoint down')),
    })
    auth.configure({ autoRefresh: false })
    auth.setTokens(await login(key))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    await revoke(key)

    const response = await auth.createFetch()(`/__test/auth/api?key=${key}`)
    expect(response.status).toBe(401)
    expect(((await response.json()) as { error: string }).error).toBe('unauthorized')
    expect(logged).toHaveBeenCalled()
  })

  test('wrapFetch() authenticates the global fetch, honours excludeUrls, and unwrapFetch() restores it', async () => {
    const key = uniqueKey('wrap')
    const auth = await signedIn(key)
    auth.wrapFetch(window.fetch)
    expect(window.fetch).not.toBe(nativeFetch)

    expect((await fetch(`/__test/auth/api?key=${key}`)).status).toBe(200)
    await revoke(key)
    expect((await fetch(`/__test/auth/api?key=${key}`)).status).toBe(200)

    const plain = auth.createFetch({ excludeUrls: [/public=1/] })
    expect((await plain(`/__test/auth/api?key=${key}&public=1`)).status).toBe(401)

    const { calls, refreshes } = await stats(key)
    expect(refreshes).toBe(1)
    expect(calls.at(-1)!.token).toBeNull()

    auth.destroy()
    expect(window.fetch).toBe(nativeFetch)
  })
})
