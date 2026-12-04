/**
 * Browser Storage Adapters
 *
 * StorageAdapter implementations backed by Web Storage (localStorage /
 * sessionStorage) and document.cookie.
 *
 * Security note: anything stored here is readable by any script running on
 * the page (XSS). In-memory storage (the default) is the safest choice; use
 * these only when tokens must survive a page reload.
 */

import { AuthError, type StorageAdapter, type StorageType } from '../../types'
import { getCookie, setCookie, deleteCookie, type CookieAttributes } from '../../utils/cookie'
import { isStorageAvailable } from '../../utils/storage'
import { withoutUndefined } from '../../utils/defined'
import { createMemoryStorage } from './storage-memory'

/**
 * Web Storage adapter options
 */
export interface WebStorageOptions {
  /** Key prefix (default: 'authkeeper:') */
  prefix?: string
}

/**
 * StorageAdapter backed by a Web Storage object (localStorage / sessionStorage)
 */
export class WebStorageAdapter implements StorageAdapter {
  /** Prefix of the keys in `storage` */
  readonly prefix: string

  constructor(
    /** The Web Storage object (localStorage / sessionStorage) */
    readonly storage: Storage,
    options: WebStorageOptions = {},
  ) {
    this.prefix = options.prefix ?? 'authkeeper:'
  }

  get(key: string): string | null {
    return this.storage.getItem(this.prefix + key)
  }

  set(key: string, value: string): void {
    this.storage.setItem(this.prefix + key, value)
  }

  remove(key: string): void {
    this.storage.removeItem(this.prefix + key)
  }

  clear(): void {
    const keys: string[] = []
    for (let i = 0; i < this.storage.length; i++) {
      const key = this.storage.key(i)
      if (key !== null && key.startsWith(this.prefix)) {
        keys.push(key)
      }
    }
    keys.forEach((key) => this.storage.removeItem(key))
  }
}

/**
 * Cookie adapter options
 */
export interface CookieStorageOptions {
  /** Cookie name prefix (default: 'authkeeper_') */
  prefix?: string
  /**
   * Cookie attributes. Defaults: `path: '/'`, `secure: true`,
   * `sameSite: 'strict'`. HttpOnly cannot be set from JavaScript.
   */
  attributes?: Omit<CookieAttributes, 'httpOnly'>
}

/**
 * StorageAdapter backed by document.cookie
 */
export class CookieStorageAdapter implements StorageAdapter {
  /** Prefix of the cookie names */
  readonly prefix: string
  private attributes: Omit<CookieAttributes, 'httpOnly'>
  private keys = new Set<string>()

  constructor(options: CookieStorageOptions = {}) {
    this.prefix = options.prefix ?? 'authkeeper_'
    this.attributes = {
      path: '/',
      secure: true,
      sameSite: 'strict',
      ...withoutUndefined(options.attributes ?? {}),
    }
  }

  get(key: string): string | null {
    return getCookie(this.prefix + key)
  }

  set(key: string, value: string): void {
    setCookie(this.prefix + key, value, this.attributes)
    this.keys.add(key)
    // Browsers silently drop cookies that are too large (~4 KB); surface it.
    if (typeof document !== 'undefined' && this.get(key) !== value) {
      throw new AuthError(
        'STORAGE_ERROR',
        `Cookie "${this.prefix + key}" was not stored (too large or blocked)`,
      )
    }
  }

  remove(key: string): void {
    const { path, domain, secure, sameSite } = this.attributes
    deleteCookie(this.prefix + key, { path, domain, secure, sameSite })
    this.keys.delete(key)
  }

  clear(): void {
    Array.from(this.keys).forEach((key) => this.remove(key))
  }
}

function getWebStorage(type: 'localStorage' | 'sessionStorage'): Storage | undefined {
  try {
    return typeof window !== 'undefined' ? window[type] : undefined
  } catch {
    // Accessing window.localStorage throws when storage is disabled
    return undefined
  }
}

/**
 * Resolve the `storage` kernel option to a StorageAdapter.
 *
 * - `undefined` / `'memory'`: no persistence (returns `undefined`); tokens
 *   live only in the token store's memory.
 * - `'localStorage'` / `'sessionStorage'`: Web Storage, falling back to an
 *   in-memory adapter where it is unavailable (SSR, privacy mode).
 * - `'cookie'`: document.cookie, falling back to memory outside browsers.
 * - a StorageAdapter object: used as-is.
 *
 * @throws {AuthError} CONFIG_ERROR for an unknown storage type
 */
export function resolveStorage(
  storage: StorageType | StorageAdapter | undefined,
): StorageAdapter | undefined {
  if (storage === undefined || storage === 'memory') {
    return undefined
  }

  if (typeof storage === 'object' && storage !== null) {
    return storage
  }

  switch (storage) {
    case 'localStorage':
    case 'sessionStorage': {
      const webStorage = getWebStorage(storage)
      return webStorage && isStorageAvailable(webStorage)
        ? new WebStorageAdapter(webStorage)
        : createMemoryStorage()
    }
    case 'cookie':
      return typeof document !== 'undefined' ? new CookieStorageAdapter() : createMemoryStorage()
    default:
      throw new AuthError('CONFIG_ERROR', `Unknown storage type: ${String(storage)}`, {
        context: { storage },
      })
  }
}
