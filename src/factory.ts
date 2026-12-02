/**
 * Factory Function
 *
 * Creates and initializes an AuthKeeper instance with core plugins.
 */

import { AuthKeeperKernel } from './kernel'
import {
  resolveStorage,
  createTokenStorePlugin,
  createTokenDecoderPlugin,
  createRefreshEnginePlugin,
  createFetchInterceptorPlugin,
} from './plugins/core'
import type { AuthKeeper, KernelOptions } from './types'

/**
 * Create an AuthKeeper instance
 *
 * Automatically installs core plugins:
 * - token-store: Token state management
 * - token-decoder: JWT decoding
 * - refresh-engine: Auto-refresh with queue
 * - storage-memory: Default secure storage
 * - fetch-interceptor: Auth header injection and 401 retry
 *
 * @param options - Configuration options
 * @returns AuthKeeper instance
 *
 * @example
 * ```typescript
 * const auth = createAuthKeeper({
 *   storage: 'memory',
 *   refreshToken: async (token) => {
 *     const res = await fetch('/api/auth/refresh', {
 *       method: 'POST',
 *       body: JSON.stringify({ refreshToken: token }),
 *     })
 *     return res.json()
 *   },
 *   autoRefresh: true,
 *   refreshThreshold: 60,
 * })
 *
 * await auth.init()
 * ```
 */
export async function createAuthKeeper(options: KernelOptions): Promise<AuthKeeper> {
  // Create kernel
  const kernel = new AuthKeeperKernel(options)

  // Register and install core plugins
  // 1. token-store (restores persisted tokens from the configured storage)
  await kernel.register(createTokenStorePlugin({ storage: resolveStorage(options.storage) }))

  // 2. token-decoder
  await kernel.register(createTokenDecoderPlugin())

  // 3. refresh-engine
  await kernel.register(
    createRefreshEnginePlugin({
      refreshFn: options.refreshToken,
      threshold: options.refreshThreshold,
    }),
  )

  // 5. fetch-interceptor
  await kernel.register(createFetchInterceptorPlugin())

  // Initialize kernel
  await kernel.init()

  // Resume auto-refresh for tokens restored from storage
  if (kernel.getAccessToken() && !kernel.isExpired()) {
    kernel.scheduleRefresh()
  } else if (
    kernel.getAccessToken() &&
    kernel.getRefreshToken() &&
    kernel.getOptions().autoRefresh !== false
  ) {
    // Restored tokens already expired: refresh them in the background
    // (`await auth.refresh()` joins this refresh). A failure is reported as
    // an 'error' event / onError, like any refresh failure.
    kernel.refresh().catch(() => {})
  }

  return kernel
}
