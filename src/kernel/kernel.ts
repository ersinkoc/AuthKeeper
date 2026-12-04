/**
 * AuthKeeper Kernel
 *
 * The micro-kernel that orchestrates plugins and manages auth state.
 * Most functionality is delegated to core plugins.
 */

import { EventBus } from './event-bus'
import { withoutUndefined } from '../utils/defined'
import { PluginRegistry } from './plugin-registry'
import { TabSync, describeSyncScope, type SyncMessage } from './tab-sync'
import {
  AuthError,
  type AuthKeeper,
  type KernelOptions,
  type Plugin,
  type PluginInfo,
  type TokenSet,
  type TokenPayload,
  type LogoutOptions,
  type AuthFetch,
  type FetchInterceptorOptions,
  type EventType,
  type EventHandler,
  type Unsubscribe,
  type AuthEvent,
  type StoredTokens,
} from '../types'
import type {
  TokenStoreAPI,
  TokenDecoderAPI,
  RefreshEngineAPI,
  RefreshCoordinator,
  FetchInterceptorAPI,
} from '../plugins/core'

/**
 * How long a refresh waits for the session another tab has just stored
 * (its message is on the way) before refreshing itself
 */
export const REMOTE_SESSION_WAIT = 1000

/** Refresh tokens remembered as replaced by another tab */
const MAX_REPLACED = 16

/** A token store with what tab sync needs (the core token-store plugin has it) */
type SyncableTokenStore = TokenStoreAPI &
  Required<Pick<TokenStoreAPI, 'replace' | 'readPersisted' | 'getStorage'>>

function isSyncableStore(store: TokenStoreAPI | undefined): store is SyncableTokenStore {
  return (
    typeof store?.replace === 'function' &&
    typeof store.readPersisted === 'function' &&
    typeof store.getStorage === 'function'
  )
}

/** A TokenSet describing stored tokens */
function toTokenSet(tokens: StoredTokens): TokenSet {
  const set: TokenSet = { accessToken: tokens.accessToken, tokenType: tokens.tokenType }
  if (tokens.refreshToken !== null) set.refreshToken = tokens.refreshToken
  if (tokens.expiresAt !== null) set.expiresAt = tokens.expiresAt / 1000
  return set
}

/**
 * AuthKeeperKernel - Main kernel implementation
 */
export class AuthKeeperKernel implements AuthKeeper {
  private pluginRegistry: PluginRegistry
  private eventBus: EventBus
  private options: KernelOptions
  private initialized: boolean = false
  /** Bumped by destroy(): an init() that was in progress stops there */
  private lifecycle = 0
  /** Cross-tab sync, while `syncTabs` is on and the storage is shared */
  private tabSync: TabSync | null = null
  /** Refresh tokens another tab replaced (refreshed or signed out) */
  private replacedRemotely = new Set<string>()
  /** Waiting for the next change adopted from another tab */
  private remoteWaiters = new Set<() => void>()

  constructor(options: KernelOptions) {
    this.options = {
      autoRefresh: true,
      refreshThreshold: 60,
      ...withoutUndefined(options),
    }

    this.pluginRegistry = new PluginRegistry()
    this.eventBus = new EventBus()
  }

  // ============================================================================
  // Lifecycle
  // ============================================================================

  /**
   * Initialize the kernel
   *
   * 1. Install core plugins
   * 2. Install user-provided plugins
   * 3. Load tokens from storage
   * 4. Schedule refresh if authenticated
   */
  async init(): Promise<void> {
    if (this.initialized) {
      return
    }

    // Core plugins will be installed in Phase 4
    // For now, we just mark as initialized

    // Install user-provided plugins
    const lifecycle = this.lifecycle
    if (this.options.plugins) {
      for (const plugin of this.options.plugins) {
        await this.register(plugin)
        if (this.lifecycle !== lifecycle) return
      }
    }

    this.initialized = true
    this.updateTabSync()
  }

  /**
   * Destroy the kernel and cleanup
   */
  destroy(): void {
    this.lifecycle++

    // Cancel any scheduled refreshes
    this.cancelScheduledRefresh()

    // Close the channel to the other tabs and give up / release the refresh lock
    this.stopTabSync()

    // Clear event handlers
    this.eventBus.clear()

    // Uninstall all plugins
    const pluginNames = this.pluginRegistry.getNames()
    for (const name of pluginNames) {
      // Not awaited: uninstall() catches plugin errors and destroy() stays synchronous
      void this.pluginRegistry.uninstall(name)
    }

    this.pluginRegistry.clear()
    this.initialized = false
  }

  // ============================================================================
  // Token Management
  // ============================================================================

  /**
   * Set authentication tokens
   *
   * Delegates to token-store plugin.
   */
  setTokens(tokens: TokenSet): void {
    const tokenStore = this.pluginRegistry.getApi<TokenStoreAPI>('token-store')
    if (!tokenStore) {
      throw new AuthError('CONFIG_ERROR', 'token-store plugin not installed')
    }

    tokenStore.set(tokens)

    // Emit login event - but not when the refresh engine is storing the
    // result of a token refresh (that is reported as a 'refresh' event)
    const refreshEngine = this.pluginRegistry.getApi<RefreshEngineAPI>('refresh-engine')
    const isRefresh = refreshEngine?.isApplyingRefresh?.() === true
    if (!isRefresh) {
      // A new session: refreshes of the previous one are not continued
      this.replacedRemotely.clear()
      this.emit({
        type: 'login',
        tokens,
        timestamp: Date.now(),
      })
    }

    // Tell the other tabs
    this.tabSync?.publish(isRefresh ? 'refresh' : 'login', tokenStore.get())

    // Schedule auto-refresh if enabled
    if (this.options.autoRefresh && !this.isExpired()) {
      this.scheduleRefresh()
    }
  }

  /**
   * Get access token
   *
   * Delegates to token-store plugin.
   */
  getAccessToken(): string | null {
    const tokenStore = this.pluginRegistry.getApi<TokenStoreAPI>('token-store')
    if (!tokenStore) {
      return null
    }

    return tokenStore.getAccessToken()
  }

  /**
   * Get refresh token
   *
   * Delegates to token-store plugin.
   */
  getRefreshToken(): string | null {
    const tokenStore = this.pluginRegistry.getApi<TokenStoreAPI>('token-store')
    if (!tokenStore) {
      return null
    }

    return tokenStore.getRefreshToken()
  }

  /**
   * Clear all tokens
   */
  clearTokens(): void {
    // Nothing left to refresh: a pending scheduled refresh would only fail
    // with REFRESH_TOKEN_MISSING
    this.cancelScheduledRefresh()

    const tokenStore = this.pluginRegistry.getApi<TokenStoreAPI>('token-store')
    if (tokenStore) {
      tokenStore.clear()
    }

    // A local change: messages about older sessions are ignored from now on
    this.replacedRemotely.clear()
    this.tabSync?.touch()
  }

  // ============================================================================
  // Auth State
  // ============================================================================

  /**
   * Check if user is authenticated
   */
  isAuthenticated(): boolean {
    const accessToken = this.getAccessToken()
    return accessToken !== null && !this.isExpired()
  }

  /**
   * Check if token is expired
   *
   * Delegates to token-store plugin.
   */
  isExpired(): boolean {
    const tokenStore = this.pluginRegistry.getApi<TokenStoreAPI>('token-store')
    if (!tokenStore) {
      return true
    }

    return tokenStore.isExpired()
  }

  /**
   * Get token expiration date
   *
   * Delegates to token-store plugin.
   */
  getExpiresAt(): Date | null {
    const tokenStore = this.pluginRegistry.getApi<TokenStoreAPI>('token-store')
    if (!tokenStore) {
      return null
    }

    return tokenStore.getExpiresAt()
  }

  /**
   * Get time until expiry in milliseconds
   *
   * Delegates to token-store plugin.
   */
  getTimeUntilExpiry(): number | null {
    const tokenStore = this.pluginRegistry.getApi<TokenStoreAPI>('token-store')
    if (!tokenStore) {
      return null
    }

    return tokenStore.getExpiresIn()
  }

  // ============================================================================
  // Token Decoding
  // ============================================================================

  /**
   * Decode token payload
   *
   * Delegates to token-decoder plugin.
   */
  decode<T = TokenPayload>(): T | null {
    const tokenDecoder = this.pluginRegistry.getApi<TokenDecoderAPI>('token-decoder')
    if (!tokenDecoder) {
      return null
    }

    return tokenDecoder.decode<T>()
  }

  /**
   * Get specific claim from token
   *
   * Delegates to token-decoder plugin.
   */
  getClaim<K extends keyof TokenPayload>(key: K): TokenPayload[K] | undefined {
    const tokenDecoder = this.pluginRegistry.getApi<TokenDecoderAPI>('token-decoder')
    if (!tokenDecoder) {
      return undefined
    }

    return tokenDecoder.getClaim(key)
  }

  /**
   * Get multiple claims from token
   *
   * Delegates to token-decoder plugin.
   */
  getClaims<K extends keyof TokenPayload>(keys: K[]): Pick<TokenPayload, K> {
    const tokenDecoder = this.pluginRegistry.getApi<TokenDecoderAPI>('token-decoder')
    if (!tokenDecoder) {
      return {} as Pick<TokenPayload, K>
    }

    return tokenDecoder.getClaims(keys)
  }

  // ============================================================================
  // Refresh
  // ============================================================================

  /**
   * Manually refresh tokens
   *
   * Delegates to refresh-engine plugin.
   */
  async refresh(): Promise<TokenSet> {
    const refreshEngine = this.pluginRegistry.getApi<RefreshEngineAPI>('refresh-engine')
    if (!refreshEngine) {
      throw new AuthError('CONFIG_ERROR', 'refresh-engine plugin not installed')
    }

    return refreshEngine.refresh()
  }

  /**
   * Schedule automatic refresh
   *
   * Delegates to refresh-engine plugin.
   */
  scheduleRefresh(): void {
    if (!this.options.autoRefresh) {
      return
    }

    const refreshEngine = this.pluginRegistry.getApi<RefreshEngineAPI>('refresh-engine')
    if (refreshEngine) {
      refreshEngine.scheduleRefresh()
    }
  }

  /**
   * Cancel scheduled refresh
   *
   * Delegates to refresh-engine plugin.
   */
  cancelScheduledRefresh(): void {
    const refreshEngine = this.pluginRegistry.getApi<RefreshEngineAPI>('refresh-engine')
    if (refreshEngine) {
      refreshEngine.cancelScheduledRefresh()
    }
  }

  // ============================================================================
  // Logout
  // ============================================================================

  /**
   * Logout user
   *
   * Clears tokens and emits logout event. Only this tab is signed out unless
   * `allTabs` is set (and `syncTabs` is active).
   */
  logout(options: LogoutOptions = {}): void {
    // Cancel scheduled refresh
    this.cancelScheduledRefresh()

    // Clear tokens
    this.clearTokens()

    if (options.allTabs) {
      this.tabSync?.publish('logout', null)
    }

    // Emit logout event
    this.emit({
      type: 'logout',
      reason: 'manual',
      timestamp: Date.now(),
    })

    // Handle redirect if specified
    if (options.redirect && typeof window !== 'undefined') {
      window.location.href = options.redirect
    }
  }

  // ============================================================================
  // Interceptors
  // ============================================================================

  /**
   * Create authenticated fetch function
   *
   * Delegates to fetch-interceptor plugin.
   */
  createFetch(options?: FetchInterceptorOptions): AuthFetch {
    const fetchInterceptor = this.pluginRegistry.getApi<FetchInterceptorAPI>('fetch-interceptor')
    if (!fetchInterceptor) {
      // Return regular fetch if plugin not installed
      return fetch.bind(globalThis)
    }

    return fetchInterceptor.createFetch(options)
  }

  /**
   * Wrap global fetch with auth
   *
   * Delegates to fetch-interceptor plugin.
   */
  wrapFetch(fetch: typeof globalThis.fetch): void {
    const fetchInterceptor = this.pluginRegistry.getApi<FetchInterceptorAPI>('fetch-interceptor')
    if (fetchInterceptor) {
      fetchInterceptor.wrapFetch(fetch)
    }
  }

  // ============================================================================
  // Plugin Management
  // ============================================================================

  /**
   * Register and install a plugin
   *
   * The returned promise rejects when the plugin cannot be registered or
   * installed. The failure is also emitted as an 'error' event (context
   * 'plugin') and passed to `onError`, so a caller that does not await the
   * promise does not get an unhandled rejection.
   */
  register(plugin: Plugin): Promise<void> {
    const result = this.registerPlugin(plugin)
    result.catch((error: AuthError) => {
      // PluginRegistry only throws AuthError (CONFIG_ERROR)
      this.emit({ type: 'error', error, context: 'plugin', timestamp: Date.now() })
    })
    return result
  }

  private async registerPlugin(plugin: Plugin): Promise<void> {
    this.pluginRegistry.register(plugin)
    try {
      await this.pluginRegistry.install(plugin.name, this)
    } catch (error) {
      // Drop the half-registered plugin so it can be registered again
      await this.pluginRegistry.uninstall(plugin.name)
      throw error
    }
  }

  /**
   * Unregister a plugin
   */
  async unregister(pluginName: string): Promise<void> {
    await this.pluginRegistry.uninstall(pluginName)
  }

  /**
   * Get plugin by name
   */
  getPlugin<P extends Plugin>(name: string): P | undefined {
    return this.pluginRegistry.get<P>(name)
  }

  /**
   * List all plugins
   */
  listPlugins(): PluginInfo[] {
    return this.pluginRegistry.list()
  }

  // ============================================================================
  // Event System
  // ============================================================================

  /**
   * Emit an event
   */
  emit(event: AuthEvent): void {
    this.eventBus.emit(event)

    // Call global error handler if it's an error event
    // A user callback's error that nobody listens for is logged, not dropped
    if (
      event.type === 'error' &&
      event.error.code === 'CALLBACK_ERROR' &&
      !this.options.onError &&
      this.eventBus.getHandlerCount('error') === 0
    ) {
      console.error(`[AuthKeeper] ${event.error.message}:`, event.error.cause ?? event.error)
    }

    // An error thrown (or rejected) by onError itself is logged, never
    // thrown into the library code that reported the error
    if (event.type === 'error' && this.options.onError) {
      try {
        const result: unknown = this.options.onError(event.error)
        if (result && typeof (result as Promise<unknown>).then === 'function') {
          ;(result as Promise<unknown>).then(undefined, logOnErrorFailure)
        }
      } catch (error) {
        logOnErrorFailure(error)
      }
    }
  }

  /**
   * Subscribe to events
   */
  on<E extends EventType>(eventType: E, handler: EventHandler<E>): Unsubscribe {
    return this.eventBus.on(eventType, handler)
  }

  /**
   * Unsubscribe from events
   */
  off<E extends EventType>(eventType: E, handler: EventHandler<E>): void {
    this.eventBus.off(eventType, handler)
  }

  // ============================================================================
  // Configuration
  // ============================================================================

  /**
   * Update configuration
   */
  configure(options: Partial<KernelOptions>): void {
    this.options = {
      ...this.options,
      ...withoutUndefined(options),
    }

    if (options.syncTabs !== undefined) {
      this.updateTabSync()
    }

    // Update refresh engine threshold if changed
    if (options.refreshThreshold !== undefined) {
      const refreshEngine = this.pluginRegistry.getApi<RefreshEngineAPI>('refresh-engine')
      if (refreshEngine && refreshEngine.setThreshold) {
        refreshEngine.setThreshold(options.refreshThreshold)
      }
    }
  }

  /**
   * Get current configuration
   */
  getOptions(): KernelOptions {
    // syncTabs: whether sync is active (false where the storage is not
    // shared between tabs or outside browsers)
    return { ...this.options, syncTabs: this.tabSync !== null }
  }

  // ============================================================================
  // Tab Sync
  // ============================================================================

  /** Start or stop cross-tab sync to match `syncTabs` */
  private updateTabSync(): void {
    if (!this.initialized || this.options.syncTabs !== true) {
      this.stopTabSync()
      return
    }
    if (this.tabSync) return

    const store = this.pluginRegistry.getApi<TokenStoreAPI>('token-store')
    if (!isSyncableStore(store)) return
    const scope = describeSyncScope(store.getStorage())
    if (!scope) return

    const sync = TabSync.open({
      ...scope,
      onMessage: (message) => this.applyRemote(store, message),
    })
    if (!sync) return
    this.tabSync = sync

    const coordinator: RefreshCoordinator = {
      exclusive: (task) => sync.exclusive(task),
      beforeRefresh: (refreshToken) => this.awaitNewerSession(store, refreshToken),
      replacement: (refreshToken) => this.replacementFor(store, refreshToken),
    }
    this.pluginRegistry.getApi<RefreshEngineAPI>('refresh-engine')?.setCoordinator?.(coordinator)
  }

  private stopTabSync(): void {
    if (!this.tabSync) return
    this.tabSync.close()
    this.tabSync = null
    this.pluginRegistry.getApi<RefreshEngineAPI>('refresh-engine')?.setCoordinator?.(null)
    this.replacedRemotely.clear()
    this.remoteWaiters.forEach((wake) => wake())
  }

  /**
   * Adopt a change made in another tab: update the in-memory session (the
   * other tab has already written the storage) and emit the same event as
   * there, marked `remote`, followed by a 'tab-sync' event
   */
  private applyRemote(tokenStore: SyncableTokenStore, message: SyncMessage): void {
    const current = tokenStore.get()
    const timestamp = Date.now()
    const remote = { remote: true, sourceTabId: message.source }

    if (message.tokens === null) {
      // logout({ allTabs: true }) in another tab
      if (!current) return
      this.noteReplaced(current.refreshToken)
      this.cancelScheduledRefresh()
      tokenStore.replace(null)
      this.emit({ type: 'logout', reason: 'tab-sync', timestamp, ...remote })
    } else {
      const tokens = message.tokens
      // A refresh of a session this tab has signed out of stays out
      if (message.action === 'refresh' && !current) return
      if (
        current &&
        current.accessToken === tokens.accessToken &&
        current.refreshToken === tokens.refreshToken
      ) {
        return
      }

      const previousExpiresAt = this.getExpiresAt()
      this.noteReplaced(current?.refreshToken ?? null)
      tokenStore.replace(tokens)
      const tokenSet = toTokenSet(tokens)
      if (message.action === 'refresh') {
        this.emit({
          type: 'refresh',
          tokens: tokenSet,
          previousExpiresAt,
          newExpiresAt: this.getExpiresAt(),
          timestamp,
          ...remote,
        })
      } else {
        this.emit({ type: 'login', tokens: tokenSet, timestamp, ...remote })
      }

      // Reschedule auto-refresh for the new expiry
      this.cancelScheduledRefresh()
      if (!this.isExpired()) {
        this.scheduleRefresh()
      }
    }

    this.emit({
      type: 'tab-sync',
      action: message.action,
      sourceTabId: message.source,
      timestamp,
    })
    this.remoteWaiters.forEach((wake) => wake())
  }

  private noteReplaced(refreshToken: string | null): void {
    if (refreshToken === null) return
    this.replacedRemotely.delete(refreshToken)
    this.replacedRemotely.add(refreshToken)
    if (this.replacedRemotely.size > MAX_REPLACED) {
      const oldest = this.replacedRemotely.values().next().value as string
      this.replacedRemotely.delete(oldest)
    }
  }

  /** The session another tab replaced `refreshToken` with (null if none) */
  private replacementFor(tokenStore: SyncableTokenStore, refreshToken: string): TokenSet | null {
    if (!this.replacedRemotely.has(refreshToken)) return null
    const current = tokenStore.get()
    return current ? toTokenSet(current) : null
  }

  /**
   * Before refreshing with `refreshToken` (refresh lock held): if the storage
   * already holds a newer session from another tab, its message is on the
   * way - wait for it (up to REMOTE_SESSION_WAIT) instead of refreshing with a
   * refresh token that may have been rotated out.
   */
  private async awaitNewerSession(
    tokenStore: SyncableTokenStore,
    refreshToken: string,
  ): Promise<TokenSet | null> {
    const persisted = tokenStore.readPersisted()
    // (the session is there: the refresh engine checked that it still holds `refreshToken`)
    const current = tokenStore.get()!
    if (
      persisted !== null &&
      persisted.refreshToken !== refreshToken &&
      persisted.setAt > current.setAt
    ) {
      await this.waitForRemote(REMOTE_SESSION_WAIT)
    }
    return this.replacementFor(tokenStore, refreshToken)
  }

  /** Resolves on the next change adopted from another tab, after `ms`, or when sync stops */
  private waitForRemote(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const wake = (): void => {
        clearTimeout(timer)
        this.remoteWaiters.delete(wake)
        resolve()
      }
      const timer = setTimeout(wake, ms)
      this.remoteWaiters.add(wake)
    })
  }
}

function logOnErrorFailure(error: unknown): void {
  console.error('[AuthKeeper] Error in onError handler:', error)
}
