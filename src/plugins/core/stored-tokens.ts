/**
 * StoredTokens validation (internal: shared by the token store and tab sync,
 * not re-exported)
 */

import type { StoredTokens } from '../../types'

/** Whether `value` is a well-formed StoredTokens record */
export function isStoredTokens(value: unknown): value is StoredTokens {
  if (value === null || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return (
    typeof v['accessToken'] === 'string' &&
    v['accessToken'] !== '' &&
    (v['refreshToken'] === null || typeof v['refreshToken'] === 'string') &&
    typeof v['tokenType'] === 'string' &&
    (v['expiresAt'] === null || isFiniteNumber(v['expiresAt'])) &&
    isFiniteNumber(v['setAt']) &&
    isFiniteNumber(v['refreshCount'])
  )
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}
