/**
 * Web Storage and cookies in Chromium: a full localStorage (real
 * QuotaExceededError), storage that is blocked, and the browser's cookie size
 * limit. Run with `npm run test:browser`.
 */
import { afterEach, describe, expect, test } from 'vitest'
import type { AuthError, AuthEvent } from '../../src'
import { create, destroyAll, login, refresher, sleep, token, uniqueKey } from './harness'

const KEY = 'authkeeper:tokens'

afterEach(() => {
  destroyAll()
  localStorage.clear()
  for (const cookie of document.cookie.split(';')) {
    const name = cookie.split('=')[0].trim()
    if (name) document.cookie = `${name}=; path=/; max-age=0; secure; samesite=strict`
  }
})

/** Fills localStorage until the browser refuses more; returns how many characters went in */
function fillLocalStorage(): number {
  let stored = 0
  let chunk = 'x'.repeat(1024 * 1024)
  for (let i = 0; chunk.length > 0; i++) {
    try {
      localStorage.setItem(`filler-${i}`, chunk)
      stored += chunk.length
    } catch {
      chunk = chunk.slice(0, Math.floor(chunk.length / 2))
    }
  }
  return stored
}

function storageErrors(auth: { on(type: 'error', handler: (event: AuthEvent) => void): unknown }) {
  const errors: AuthError[] = []
  auth.on('error', (event) => {
    if (event.type === 'error' && event.context === 'storage') errors.push(event.error)
  })
  return errors
}

describe('localStorage quota', () => {
  test('a login that does not fit is kept in memory and reported', async () => {
    const key = uniqueKey('quota')
    const auth = await create({ storage: 'localStorage', refreshToken: refresher(key) })
    const errors = storageErrors(auth)
    expect(fillLocalStorage()).toBeGreaterThan(1024 * 1024)

    const tokens = await login(key)
    auth.setTokens(tokens)
    expect(auth.isAuthenticated()).toBe(true)
    expect(localStorage.getItem(KEY)).toBeNull()
    // (events are delivered asynchronously)
    await expect.poll(() => errors).toHaveLength(1)
    expect(errors[0].code).toBe('STORAGE_ERROR')
    expect((errors[0].cause as DOMException).name).toBe('QuotaExceededError')

    // With room again, the next token change is persisted.
    for (let i = 0; localStorage.getItem(`filler-${i}`) !== null; i++)
      localStorage.removeItem(`filler-${i}`)
    await auth.refresh()
    expect(JSON.parse(localStorage.getItem(KEY)!)).toMatchObject({
      accessToken: auth.getAccessToken(),
    })
  })

  test('a session persisted before the storage filled up is still restored', async () => {
    const key = uniqueKey('quota-restore')
    const first = await create({ storage: 'localStorage', refreshToken: refresher(key) })
    first.setTokens(await login(key))
    const accessToken = first.getAccessToken()
    fillLocalStorage()

    // A new page load while localStorage is full: reading still works.
    const auth = await create({ storage: 'localStorage', refreshToken: refresher(key) })
    expect(auth.getAccessToken()).toBe(accessToken)
    expect(auth.isAuthenticated()).toBe(true)
    // ... and so does the logout.
    auth.logout()
    expect(localStorage.getItem(KEY)).toBeNull()
  })
})

describe('blocked storage', () => {
  test('when the page may not use localStorage, sessions live in memory', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'localStorage')!
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('Access is denied for this document.', 'SecurityError')
      },
    })
    try {
      const key = uniqueKey('blocked')
      const auth = await create({ storage: 'localStorage', refreshToken: refresher(key) })
      const errors = storageErrors(auth)
      auth.setTokens(await login(key))
      expect(auth.isAuthenticated()).toBe(true)
      await auth.refresh()
      auth.logout()
      expect(auth.isAuthenticated()).toBe(false)
      await sleep(10)
      expect(errors).toEqual([])
    } finally {
      Object.defineProperty(window, 'localStorage', descriptor)
    }
    expect(localStorage.getItem(KEY)).toBeNull()
  })
})

describe('cookie storage', () => {
  test('tokens round-trip through real Secure, SameSite=Strict cookies on localhost', async () => {
    const key = uniqueKey('cookie')
    const auth = await create({ storage: 'cookie', refreshToken: refresher(key) })
    auth.setTokens(await login(key))
    expect(document.cookie).toContain('authkeeper_tokens=')

    const again = await create({ storage: 'cookie', refreshToken: refresher(key) })
    expect(again.getAccessToken()).toBe(auth.getAccessToken())
    again.logout()
    expect(document.cookie).not.toContain('authkeeper_tokens=')
  })

  test('a token set larger than the browser keeps in a cookie is reported, not silently lost', async () => {
    const key = uniqueKey('cookie-size')
    const auth = await create({ storage: 'cookie', refreshToken: refresher(key) })
    const errors = storageErrors(auth)
    const large = token({
      sub: 'big',
      exp: Math.floor(Date.now() / 1000) + 3600,
      pad: 'p'.repeat(5000),
    })
    auth.setTokens({ accessToken: large, refreshToken: 'r' })

    expect(auth.getAccessToken()).toBe(large)
    await expect.poll(() => errors.map((error) => error.code)).toEqual(['STORAGE_ERROR'])
    expect(document.cookie).not.toContain('authkeeper_tokens=')
  })
})
