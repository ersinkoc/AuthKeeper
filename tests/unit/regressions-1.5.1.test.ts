/**
 * Regression tests for bugs present in 1.5.0, found by the real-browser suite
 * (tests/browser); each one failed before the fix
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { createAuthKeeper } from '../../src'
import { isStorageAvailable } from '../../src/utils/storage'
import { TEST_ACCESS_TOKEN } from '../fixtures/test-tokens'

/** A Storage whose writes fail with `error` (a full or a disabled storage) */
function failingWrites(entries: Record<string, string>, error: unknown): Storage {
  const data = new Map(Object.entries(entries))
  return {
    get length() {
      return data.size
    },
    key: (index: number) => Array.from(data.keys())[index] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: () => {
      throw error
    },
    removeItem: (key: string) => void data.delete(key),
    clear: () => data.clear(),
  }
}

const quotaError = () => new DOMException('The quota has been exceeded.', 'QuotaExceededError')

describe('a full localStorage', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('is still used: the persisted session is restored and logout removes it', async () => {
    const stored = JSON.stringify({
      accessToken: TEST_ACCESS_TOKEN,
      refreshToken: 'refresh',
      tokenType: 'Bearer',
      expiresAt: Date.now() + 3600_000,
      setAt: Date.now(),
      refreshCount: 1,
    })
    const storage = failingWrites({ 'authkeeper:tokens': stored, other: 'x' }, quotaError())
    vi.stubGlobal('localStorage', storage)

    const auth = await createAuthKeeper({ storage: 'localStorage', refreshToken: vi.fn() })
    expect(auth.getAccessToken()).toBe(TEST_ACCESS_TOKEN)
    auth.logout()
    expect(storage.getItem('authkeeper:tokens')).toBeNull()
    auth.destroy()
  })

  it('isStorageAvailable(): full (quota error, legacy code 22) counts, empty or disabled does not', () => {
    expect(isStorageAvailable(failingWrites({ a: '1' }, quotaError()))).toBe(true)
    expect(isStorageAvailable(failingWrites({ a: '1' }, { name: 'Error', code: 22 }))).toBe(true)
    // Nothing stored and nothing fits (e.g. old Safari private mode): unusable
    expect(isStorageAvailable(failingWrites({}, quotaError()))).toBe(false)
    expect(isStorageAvailable(failingWrites({ a: '1' }, new Error('denied')))).toBe(false)
    expect(isStorageAvailable(failingWrites({ a: '1' }, 'denied'))).toBe(false)
    expect(isStorageAvailable(failingWrites({ a: '1' }, null))).toBe(false)
  })
})
