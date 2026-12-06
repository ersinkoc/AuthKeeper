/**
 * Fetch Interceptor Plugin
 *
 * Core plugin for fetch() wrapper with auth header injection and 401 retry.
 * - Injects Authorization header
 * - URL filtering (include/exclude)
 * - 401 retry after token refresh
 */

import type { Plugin, AuthKeeper, AuthFetch, FetchInterceptorOptions } from '../../types'
import { reportRejection } from '../../utils/callback'

/**
 * Fetch Interceptor API
 */
export interface FetchInterceptorAPI {
  createFetch(options?: FetchInterceptorOptions): AuthFetch
  wrapFetch(fetch: typeof globalThis.fetch): void
  unwrapFetch(): void
}

/**
 * FetchInterceptorPlugin class
 */
export class FetchInterceptorPlugin implements Plugin {
  name = 'fetch-interceptor'
  version = '1.0.0'
  type = 'core' as const

  private kernel!: AuthKeeper
  private originalFetch: typeof globalThis.fetch | null = null

  /**
   * The fetch implementation used to perform requests.
   *
   * While the global fetch is wrapped, this is the original (unwrapped)
   * fetch; calling `globalThis.fetch` from inside the wrapper would recurse
   * into the wrapper itself.
   */
  private baseFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const impl = this.originalFetch ?? globalThis.fetch
    return impl(input, init)
  }

  install(kernel: AuthKeeper): FetchInterceptorAPI {
    this.kernel = kernel

    return {
      createFetch: this.createFetch.bind(this),
      wrapFetch: this.wrapFetch.bind(this),
      unwrapFetch: this.unwrapFetch.bind(this),
    }
  }

  /**
   * Create authenticated fetch function
   */
  private createFetch(options: FetchInterceptorOptions = {}): AuthFetch {
    const {
      headerName = 'Authorization',
      headerPrefix = 'Bearer ',
      includeUrls = [],
      excludeUrls = [],
      retry401 = true,
      maxRetries = 1,
      onUnauthorized,
    } = options

    return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      // Determine URL
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url

      // String patterns are matched against the URL without its query string
      // and fragment, so `?next=api.example.com` cannot pull a foreign URL
      // into the allow-list (and leak the token). RegExps see the full URL.
      const urlWithoutQuery = url.replace(/[?#][\s\S]*$/, '')
      const matches = (pattern: string | RegExp): boolean =>
        typeof pattern === 'string' ? urlWithoutQuery.includes(pattern) : pattern.test(url)

      // Check if we should add auth header
      const shouldInclude = includeUrls.length === 0 || includeUrls.some(matches)
      const shouldExclude = excludeUrls.some(matches)

      // If excluded or not included, just call fetch normally
      if (!shouldInclude || shouldExclude) {
        return this.baseFetch(input, init)
      }

      // A Request's body can only be read once: keep a pristine copy for the
      // 401 retry before the first attempt consumes it.
      const isRequest = typeof Request !== 'undefined' && input instanceof Request
      const canRetry = retry401 && maxRetries > 0
      const pristineRequest = canRetry && isRequest ? input.clone() : null

      // Add auth header. Start from the Request's own headers so that passing
      // an explicit `headers` init does not drop them.
      let sentToken = this.kernel.getAccessToken()
      const headers = new Headers(init?.headers ?? (isRequest ? input.headers : undefined))

      if (sentToken) {
        headers.set(headerName, headerPrefix + sentToken)
      }

      // Make request
      let response = await this.baseFetch(input, {
        ...init,
        headers,
      })

      // No retry configured: still tell the app about the 401
      if (!canRetry && response.status === 401 && onUnauthorized) {
        reportRejection(onUnauthorized(response), this.kernel, 'network', 'onUnauthorized')
      }

      // Handle 401: refresh the tokens and retry, up to maxRetries times
      for (
        let attempt = 0;
        canRetry && response.status === 401 && attempt < maxRetries;
        attempt++
      ) {
        // Call onUnauthorized callback
        // (a sync throw rejects this fetch; an async rejection is reported)
        if (onUnauthorized) {
          reportRejection(onUnauthorized(response), this.kernel, 'network', 'onUnauthorized')
        }

        // Tokens already replaced since this request was sent (another
        // request's refresh finished first): retry with them, don't refresh again
        const current = this.kernel.getAccessToken()
        if (!current || current === sentToken) {
          try {
            // Refresh token
            await this.kernel.refresh()
          } catch (error) {
            // Refresh failed, return the 401 response
            console.error('[AuthKeeper] Token refresh failed during 401 retry:', error)
            break
          }
        }

        // Retry request with new token
        const newToken = this.kernel.getAccessToken()
        if (!newToken) {
          break
        }
        sentToken = newToken
        headers.set(headerName, headerPrefix + newToken)

        response = await this.baseFetch(pristineRequest ? pristineRequest.clone() : input, {
          ...init,
          headers,
        })
      }

      return response
    }
  }

  /**
   * Wrap global fetch with auth
   */
  private wrapFetch(fetch: typeof globalThis.fetch): void {
    if (!this.originalFetch) {
      this.originalFetch = fetch
    }

    const authFetch = this.createFetch()
    globalThis.fetch = authFetch
  }

  /**
   * Restore original fetch
   */
  private unwrapFetch(): void {
    if (this.originalFetch) {
      globalThis.fetch = this.originalFetch
      this.originalFetch = null
    }
  }

  uninstall(): void {
    this.unwrapFetch()
  }
}

/**
 * Create fetch-interceptor plugin
 */
export function createFetchInterceptorPlugin(): FetchInterceptorPlugin {
  return new FetchInterceptorPlugin()
}
