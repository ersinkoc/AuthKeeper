/**
 * Shared helpers of the real-browser suite (see vitest.config.browser.mts for
 * the local auth server under /__test/auth/ and the tab commands).
 */
import { commands } from 'vitest/browser'
import { createAuthKeeper, type AuthKeeper, type KernelOptions, type TokenSet } from '../../src'

declare module 'vitest/browser' {
  interface BrowserCommands {
    openTab(): Promise<string>
    tabRun<T = unknown>(id: string, body: string): Promise<T>
    closeTab(id: string): Promise<void>
  }
}

export { commands }

/** A key of its own on the auth server for each test */
export const uniqueKey = (prefix: string): string =>
  `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

export async function login(
  key: string,
  ttl = 3600,
): Promise<Required<Omit<TokenSet, 'expiresAt' | 'tokenType'>>> {
  const response = await fetch(`/__test/auth/login?key=${key}&ttl=${ttl}`, { method: 'POST' })
  return (await response.json()) as Required<Omit<TokenSet, 'expiresAt' | 'tokenType'>>
}

export interface ServerStats {
  refreshes: number
  calls: { token: string | null; status: number; method: string; body: string }[]
}

export async function stats(key: string): Promise<ServerStats> {
  return (await (await fetch(`/__test/auth/stats?key=${key}`)).json()) as ServerStats
}

/** A refresh function calling the local auth server (with `fetch` captured before any wrapping) */
export function refresher(key: string, query = ''): KernelOptions['refreshToken'] {
  const nativeFetch = window.fetch.bind(window)
  return async (refreshToken) => {
    const response = await nativeFetch(`/__test/auth/refresh?key=${key}${query}`, {
      method: 'POST',
      body: JSON.stringify({ refreshToken }),
    })
    if (!response.ok) throw new Error(`refresh failed: ${response.status}`)
    return (await response.json()) as TokenSet
  }
}

const instances = new Set<AuthKeeper>()

/** createAuthKeeper() whose instance is destroyed by `destroyAll()` */
export async function create(options: KernelOptions): Promise<AuthKeeper> {
  const auth = await createAuthKeeper(options)
  instances.add(auth)
  return auth
}

export function destroyAll(): void {
  instances.forEach((auth) => auth.destroy())
  instances.clear()
}

/** A JWT the library can decode (unsigned) */
export function token(payload: Record<string, unknown>): string {
  const encode = (value: unknown) =>
    btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode(payload)}.signature`
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))
