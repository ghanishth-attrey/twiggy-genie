/** Postgres can't store a null character or half an emoji. Nobody types them on purpose, so we remove them. */
export function clean<T>(value: T): T {
  if (typeof value === 'string') return value.replaceAll('\0', '').toWellFormed() as T;
  if (Array.isArray(value)) return value.map(clean) as T;
  return value && typeof value === 'object'
    ? (Object.fromEntries(Object.entries(value).map(([k, v]) => [clean(k), clean(v)])) as T)
    : value;
}
