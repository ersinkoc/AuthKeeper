/**
 * A copy of `options` without the keys whose value is `undefined`, so that
 * `{ ...defaults, ...withoutUndefined(options) }` keeps a default when an
 * option is passed explicitly as `undefined` (an option forwarded unset).
 */
export function withoutUndefined<T extends object>(options: T): T {
  const result = {} as T
  for (const key of Object.keys(options) as (keyof T)[]) {
    if (options[key] !== undefined) result[key] = options[key]
  }
  return result
}
