/**
 * Refresh Engine Plugin
 *
 * Core plugin for automatic token refresh with queue management.
 * - Queues concurrent refresh requests
 * - Schedules refresh before expiry
 * - Retries with exponential backoff
 */

import {
  AuthError,
  type Plugin,
  type TokenSet,
  type AuthKeeper,
  type RefreshTokenFn,
} from '../../types'

/** Minimum delay between two automatic refreshes (ms) */
const MIN_REFRESH_INTERVAL = 1000

/**
 * Longest delay setTimeout supports (2^31 - 1 ms, ~24.8 days). Larger delays
 * overflow and fire after ~1 ms, so longer waits are split into chunks.
 */
const MAX_TIMEOUT_DELAY = 2_147_483_647

/** Internal marker: the session changed while a refresh was in flight */
class SupersededRefreshError extends Error {}

/**
 * Refresh Engine API
 */
export interface RefreshEngineAPI {
  refresh(): Promise<TokenSet>
  scheduleRefresh(): void
  cancelScheduledRefresh(): void
  isRefreshing(): boolean
  /** True only while a refresh result is being stored via kernel.setTokens() */
  isApplyingRefresh?(): boolean
  getNextRefreshAt(): Date | null
  setRefreshFn(fn: RefreshTokenFn): void
  setThreshold(seconds: number): void
}

/**
 * Refresh Engine Options
 */
export interface RefreshEngineOptions {
  refreshFn: RefreshTokenFn
  threshold?: number // Seconds before expiry (default: 60)
  maxRetries?: number // Default: 3
  retryDelay?: number // Default: 1000ms
  onRefreshStart?: () => void
  onRefreshSuccess?: (tokens: TokenSet) => void
  onRefreshError?: (error: Error) => void
}

/**
 * RefreshEnginePlugin class
 */
export class RefreshEnginePlugin implements Plugin {
  name = 'refresh-engine'
  version = '1.0.0'
  type = 'core' as const

  private kernel!: AuthKeeper
  private refreshFn!: RefreshTokenFn
  private isRefreshingFlag = false
  private applyingRefresh = false
  private refreshPromise: Promise<TokenSet> | null = null
  /** Refresh token of the session the in-flight refresh belongs to */
  private refreshPromiseToken: string | null = null
  /** Pending retry backoff waits (ended early on session change / uninstall) */
  private backoffs = new Set<{ timer: ReturnType<typeof setTimeout>; resolve: () => void }>()
  private uninstalled = false
  private scheduledRefreshTimeout: ReturnType<typeof setTimeout> | null = null
  private threshold: number
  private maxRetries: number
  private retryDelay: number
  private options: RefreshEngineOptions

  constructor(options: RefreshEngineOptions) {
    this.options = options
    this.refreshFn = options.refreshFn
    // `??` rather than `||`: 0 is a meaningful value for all three options
    this.threshold = options.threshold ?? 60
    this.maxRetries = options.maxRetries ?? 3
    this.retryDelay = options.retryDelay ?? 1000
  }

  install(kernel: AuthKeeper): RefreshEngineAPI {
    this.kernel = kernel
    this.uninstalled = false

    return {
      refresh: this.refresh.bind(this),
      scheduleRefresh: this.scheduleRefresh.bind(this),
      cancelScheduledRefresh: this.cancelScheduledRefresh.bind(this),
      isRefreshing: () => this.isRefreshingFlag,
      isApplyingRefresh: () => this.applyingRefresh,
      getNextRefreshAt: this.getNextRefreshAt.bind(this),
      setRefreshFn: (fn: RefreshTokenFn) => {
        this.refreshFn = fn
      },
      setThreshold: (seconds: number) => {
        this.threshold = seconds
      },
    }
  }

  /**
   * Refresh tokens
   *
   * Queues concurrent requests - only one refresh executes at a time.
   */
  private async refresh(): Promise<TokenSet> {
    const refreshToken = this.kernel.getRefreshToken()

    // If already refreshing this session, return the same promise
    if (this.refreshPromise && this.refreshPromiseToken === refreshToken) {
      return this.refreshPromise
    }

    // A refresh of an earlier session (logout / new login since) must not be
    // joined: let it give up now instead of after its retry backoff
    this.endBackoffs()

    this.isRefreshingFlag = true
    const promise = this.executeRefresh()
    this.refreshPromise = promise
    this.refreshPromiseToken = refreshToken

    try {
      const tokens = await promise
      return tokens
    } finally {
      // An earlier session's refresh may settle after a newer one started
      if (this.refreshPromise === promise) {
        this.isRefreshingFlag = false
        this.refreshPromise = null
        this.refreshPromiseToken = null
      }
    }
  }

  /** Wait before a retry; endBackoffs() cuts the wait short */
  private waitBackoff(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const entry = {
        timer: setTimeout(() => {
          this.backoffs.delete(entry)
          resolve()
        }, ms),
        resolve,
      }
      this.backoffs.add(entry)
    })
  }

  private endBackoffs(): void {
    this.backoffs.forEach((entry) => {
      clearTimeout(entry.timer)
      entry.resolve()
    })
    this.backoffs.clear()
  }

  /**
   * Execute token refresh with retry logic
   */
  private async executeRefresh(retryCount = 0, initialRefreshToken?: string): Promise<TokenSet> {
    // Get refresh token
    const refreshToken = this.uninstalled ? null : this.kernel.getRefreshToken()

    // A retry whose session was cleared or replaced during the backoff
    // (logout, clearTokens(), destroy(), new login) is abandoned silently
    if (initialRefreshToken !== undefined && refreshToken !== initialRefreshToken) {
      throw supersededError()
    }

    // Call onRefreshStart callback
    if (this.options.onRefreshStart) {
      this.options.onRefreshStart()
    }

    if (!refreshToken) {
      const error = new AuthError('REFRESH_TOKEN_MISSING', 'No refresh token available')

      // Emit error event
      this.kernel.emit({
        type: 'error',
        error,
        context: 'refresh',
        timestamp: Date.now(),
      })

      throw error
    }

    try {
      // Get expiry before refresh for event
      const previousExpiresAt = this.kernel.getExpiresAt()

      // Call user-provided refresh function
      const newTokens = await this.refreshFn(refreshToken)

      // The session may have changed while the request was in flight
      // (logout, or a login with different tokens). Applying the result now
      // would resurrect a logged-out session or overwrite the newer one.
      if (this.kernel.getRefreshToken() !== refreshToken) {
        throw new SupersededRefreshError()
      }

      // Update tokens in store (flagged so the kernel reports a 'refresh',
      // not a 'login')
      this.applyingRefresh = true
      try {
        this.kernel.setTokens(newTokens)
      } finally {
        this.applyingRefresh = false
      }

      // Get new expiry
      const newExpiresAt = this.kernel.getExpiresAt()

      // Emit refresh event
      this.kernel.emit({
        type: 'refresh',
        tokens: newTokens,
        previousExpiresAt,
        newExpiresAt,
        timestamp: Date.now(),
      })

      // Call onRefreshSuccess callback
      if (this.options.onRefreshSuccess) {
        this.options.onRefreshSuccess(newTokens)
      }

      // Schedule next refresh (only when auto-refresh is enabled on the kernel)
      if (this.isAutoRefreshEnabled()) {
        this.scheduleRefresh()
      }

      return newTokens
    } catch (error) {
      if (error instanceof SupersededRefreshError) {
        throw supersededError()
      }

      // Retry with exponential backoff
      if (retryCount < this.maxRetries) {
        const delay = this.retryDelay * Math.pow(2, retryCount)
        await this.waitBackoff(Math.min(delay, MAX_TIMEOUT_DELAY))
        return this.executeRefresh(retryCount + 1, refreshToken)
      }

      // Max retries exceeded
      const authError = new AuthError('REFRESH_FAILED', 'Token refresh failed', {
        cause: error instanceof Error ? error : new Error(String(error)),
        context: { retryCount },
      })

      // Emit error event
      this.kernel.emit({
        type: 'error',
        error: authError,
        context: 'refresh',
        timestamp: Date.now(),
      })

      // Call onRefreshError callback
      if (this.options.onRefreshError) {
        this.options.onRefreshError(authError)
      }

      throw authError
    }
  }

  /**
   * Schedule automatic refresh
   *
   * Schedules refresh before token expires (threshold seconds before).
   */
  private scheduleRefresh(): void {
    this.cancelScheduledRefresh()

    const expiresIn = this.kernel.getTimeUntilExpiry()
    if (!expiresIn) {
      return
    }

    // Schedule refresh before expiry (threshold seconds before)
    let refreshIn = expiresIn - this.threshold * 1000

    if (refreshIn <= 0) {
      if (!this.refreshPromise) {
        // Token expires soon, refresh immediately
        this.refresh().catch((error) => {
          console.error('[AuthKeeper] Immediate refresh failed:', error)
        })
        return
      }

      // We are being called with tokens that a refresh just returned and
      // whose whole lifetime is already inside the threshold window.
      // Refreshing "immediately" would join the in-flight refresh and leave
      // nothing scheduled (auto-refresh would silently stop), so refresh
      // halfway through the remaining lifetime instead.
      refreshIn = Math.max(Math.floor(expiresIn / 2), MIN_REFRESH_INTERVAL)
    }

    if (refreshIn > MAX_TIMEOUT_DELAY) {
      // Too far away for a single timer: wait the longest supported delay,
      // then recompute the schedule from the (unchanged) expiry.
      this.scheduledRefreshTimeout = setTimeout(() => {
        this.scheduledRefreshTimeout = null
        this.scheduleRefresh()
      }, MAX_TIMEOUT_DELAY)
      return
    }

    this.scheduledRefreshTimeout = setTimeout(() => {
      this.scheduledRefreshTimeout = null
      this.refresh().catch((error) => {
        if (isSupersededError(error)) return // session ended; nothing to report
        console.error('[AuthKeeper] Scheduled refresh failed:', error)
      })
    }, refreshIn)
  }

  /**
   * Whether the kernel has automatic refresh enabled (default: true)
   */
  private isAutoRefreshEnabled(): boolean {
    if (typeof this.kernel.getOptions !== 'function') {
      return true
    }
    return this.kernel.getOptions().autoRefresh !== false
  }

  /**
   * Cancel scheduled refresh
   */
  private cancelScheduledRefresh(): void {
    if (this.scheduledRefreshTimeout) {
      clearTimeout(this.scheduledRefreshTimeout)
      this.scheduledRefreshTimeout = null
    }
  }

  /**
   * Get next scheduled refresh time
   */
  private getNextRefreshAt(): Date | null {
    const expiresAt = this.kernel.getExpiresAt()
    if (!expiresAt) {
      return null
    }

    // Calculate refresh time (threshold seconds before expiry)
    const refreshAt = new Date(expiresAt.getTime() - this.threshold * 1000)
    return refreshAt
  }

  /**
   * Uninstall plugin
   */
  uninstall(): void {
    this.cancelScheduledRefresh()
    // In-flight retries give up instead of firing after destroy()
    this.uninstalled = true
    this.endBackoffs()
  }
}

function supersededError(): AuthError {
  return new AuthError(
    'REFRESH_FAILED',
    'Session changed while refreshing (logout or new login); refresh result discarded',
    { context: { superseded: true } },
  )
}

function isSupersededError(error: unknown): boolean {
  return error instanceof AuthError && error.context?.['superseded'] === true
}

/**
 * Create refresh-engine plugin
 */
export function createRefreshEnginePlugin(options: RefreshEngineOptions): RefreshEnginePlugin {
  return new RefreshEnginePlugin(options)
}
