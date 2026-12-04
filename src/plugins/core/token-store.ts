/**
 * Token Store Plugin
 *
 * Core plugin for token state management.
 * Stores tokens in memory with metadata (setAt, refreshCount).
 */

import {
  AuthError,
  type Plugin,
  type TokenSet,
  type StoredTokens,
  type AuthKeeper,
  type StorageAdapter,
} from '../../types'
import { getTokenExpiry, isValidJwtFormat } from '../../utils/jwt'
import { isStoredTokens } from './stored-tokens'
import { notify } from '../../utils/callback'

/**
 * Token Store API
 */
export interface TokenStoreAPI {
  set(tokens: TokenSet): void
  get(): StoredTokens | null
  clear(): void
  getAccessToken(): string | null
  getRefreshToken(): string | null
  getTokenType(): string
  getExpiresAt(): Date | null
  getExpiresIn(): number | null
  isExpired(): boolean
  getSetAt(): Date | null
  getRefreshCount(): number
  /**
   * Replace the in-memory tokens with a session another tab stored (null:
   * signed out) without writing the storage or calling onSet / onClear
   */
  replace?(tokens: StoredTokens | null): void
  /** The tokens currently in the storage (null if none, unreadable or malformed) */
  readPersisted?(): StoredTokens | null
  /** The storage adapter and key tokens are persisted under (null: memory only) */
  getStorage?(): { adapter: StorageAdapter; key: string } | null
}

/**
 * Token Store Plugin Options
 */
export interface TokenStoreOptions {
  /** Reject access tokens that are not structurally valid JWTs (default: false) */
  validateOnSet?: boolean
  /**
   * Persist tokens in this adapter (default: none, tokens live only in memory).
   * Tokens are restored from it when the plugin is installed.
   */
  storage?: StorageAdapter
  /** Key used in `storage` (default: 'tokens') */
  storageKey?: string
  onSet?: (tokens: StoredTokens) => void
  onClear?: () => void
}

/**
 * TokenStorePlugin class
 */
export class TokenStorePlugin implements Plugin {
  name = 'token-store'
  version = '1.0.0'
  type = 'core' as const

  private tokens: StoredTokens | null = null
  private options: TokenStoreOptions
  private kernel: AuthKeeper | null = null

  constructor(options: TokenStoreOptions = {}) {
    this.options = options
  }

  install(kernel: AuthKeeper): TokenStoreAPI {
    this.kernel = kernel
    this.restore()

    return {
      set: this.set.bind(this),
      get: this.get.bind(this),
      clear: this.clear.bind(this),
      getAccessToken: () => this.tokens?.accessToken || null,
      getRefreshToken: () => this.tokens?.refreshToken || null,
      getTokenType: () => this.tokens?.tokenType || 'Bearer',
      getExpiresAt: () => {
        if (this.tokens?.expiresAt == null) return null
        return new Date(this.tokens.expiresAt)
      },
      getExpiresIn: () => {
        if (this.tokens?.expiresAt == null) return null
        const now = Date.now()
        const timeUntil = this.tokens.expiresAt - now
        return Math.max(0, timeUntil)
      },
      isExpired: () => {
        if (this.tokens?.expiresAt == null) return false
        return Date.now() >= this.tokens.expiresAt
      },
      getSetAt: () => {
        if (!this.tokens?.setAt) return null
        return new Date(this.tokens.setAt)
      },
      getRefreshCount: () => this.tokens?.refreshCount || 0,
      replace: (tokens: StoredTokens | null) => {
        this.tokens = tokens === null ? null : { ...tokens }
      },
      readPersisted: () => this.readPersisted(),
      getStorage: () =>
        this.options.storage ? { adapter: this.options.storage, key: this.storageKey } : null,
    }
  }

  /**
   * Set tokens
   */
  private set(tokens: TokenSet): void {
    if (typeof tokens?.accessToken !== 'string' || tokens.accessToken === '') {
      throw new AuthError('TOKEN_INVALID', 'accessToken must be a non-empty string')
    }
    if (this.options.validateOnSet && !isValidJwtFormat(tokens.accessToken)) {
      throw new AuthError('TOKEN_INVALID', 'accessToken is not a valid JWT')
    }

    // Calculate expiresAt
    // (0 is a valid value for both fields and means "already expired")
    let expiresAt: number | null
    if (isFiniteNumber(tokens.expiresAt)) {
      // expiresAt is in seconds (Unix timestamp), convert to milliseconds
      expiresAt = tokens.expiresAt * 1000
    } else if (isFiniteNumber(tokens.expiresIn)) {
      // expiresIn is in seconds, convert to milliseconds and add to now
      expiresAt = Date.now() + tokens.expiresIn * 1000
    } else {
      // No explicit expiry: fall back to the access token's JWT `exp` claim
      // (null for opaque tokens or JWTs without `exp`)
      expiresAt = getTokenExpiry(tokens.accessToken)?.getTime() ?? null
    }

    // Increment refresh count if tokens already exist
    const refreshCount = this.tokens ? this.tokens.refreshCount + 1 : 1

    this.tokens = {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken || null,
      tokenType: tokens.tokenType || 'Bearer',
      expiresAt,
      setAt: Date.now(),
      refreshCount,
    }

    this.persist(this.tokens)

    // Call callback if provided
    // Callback errors are reported, they do not undo the stored tokens
    const { onSet } = this.options
    if (onSet) {
      const tokens = this.tokens
      notify(this.kernel, 'storage', 'onSet', () => onSet(tokens))
    }
  }

  /**
   * Get tokens
   */
  private get(): StoredTokens | null {
    return this.tokens
  }

  /**
   * Clear tokens
   */
  private clear(): void {
    this.tokens = null
    this.persist(null)

    // Call callback if provided
    const { onClear } = this.options
    if (onClear) {
      notify(this.kernel, 'storage', 'onClear', () => onClear())
    }
  }

  /**
   * Uninstall plugin
   *
   * Drops the in-memory copy only: destroying an instance (e.g. on component
   * unmount) must not log the user out of the persisted session.
   */
  uninstall(): void {
    this.tokens = null
    this.kernel = null
  }

  private get storageKey(): string {
    return this.options.storageKey ?? 'tokens'
  }

  /**
   * Write tokens to the storage adapter (null removes them).
   * Failures (quota exceeded, storage disabled, ...) are reported as an
   * 'error' event with context 'storage' instead of breaking setTokens().
   */
  private persist(tokens: StoredTokens | null): void {
    const storage = this.options.storage
    if (!storage) return

    try {
      if (tokens) {
        storage.set(this.storageKey, JSON.stringify(tokens))
      } else {
        storage.remove(this.storageKey)
      }
    } catch (error) {
      this.reportStorageError('Failed to persist tokens', error)
    }
  }

  /** The tokens in the storage adapter, if readable and well-formed */
  private readPersisted(): StoredTokens | null {
    try {
      const parsed: unknown = JSON.parse(this.options.storage?.get(this.storageKey) ?? 'null')
      return isStoredTokens(parsed) ? parsed : null
    } catch {
      return null
    }
  }

  /**
   * Load tokens from the storage adapter. Corrupt or malformed entries are
   * removed rather than trusted.
   */
  private restore(): void {
    const storage = this.options.storage
    if (!storage) return

    let raw: string | null
    try {
      raw = storage.get(this.storageKey)
    } catch (error) {
      this.reportStorageError('Failed to read persisted tokens', error)
      return
    }
    if (raw == null) return

    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      parsed = null
    }

    if (isStoredTokens(parsed)) {
      this.tokens = parsed
      return
    }

    try {
      storage.remove(this.storageKey)
    } catch {
      // Ignore: the entry is ignored either way
    }
    this.reportStorageError('Discarded malformed persisted tokens')
  }

  private reportStorageError(message: string, cause?: unknown): void {
    const error = new AuthError('STORAGE_ERROR', message, {
      cause:
        // eslint-disable-next-line @typescript-eslint/no-base-to-string -- a non-Error cause is kept as its string form
        cause === undefined ? undefined : cause instanceof Error ? cause : new Error(String(cause)),
    })
    if (this.kernel && typeof this.kernel.emit === 'function') {
      this.kernel.emit({ type: 'error', error, context: 'storage', timestamp: Date.now() })
    }
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * Create token-store plugin
 */
export function createTokenStorePlugin(options?: TokenStoreOptions): TokenStorePlugin {
  return new TokenStorePlugin(options)
}
