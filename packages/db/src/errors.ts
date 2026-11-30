function pgCode(e: unknown): string | undefined {
  if (typeof e !== 'object' || e === null) return undefined;
  const direct = (e as { code?: unknown }).code;
  if (typeof direct === 'string') return direct;
  const cause = (e as { cause?: unknown }).cause;
  return cause ? pgCode(cause) : undefined;
}

export const isUniqueViolation = (e: unknown) => pgCode(e) === '23505';
export const isCheckViolation = (e: unknown) => pgCode(e) === '23514';
export const isRaisedException = (e: unknown) => pgCode(e) === 'P0001';
export const isForeignKeyViolation = (e: unknown) => pgCode(e) === '23503';
/** 22P02: text that cannot be read as the column's type (e.g. "abc" for a uuid). The web runAction shows it as a plain-English input error. */
export const isInvalidTextRepresentation = (e: unknown) => pgCode(e) === '22P02';
/** 55P03: a lock wait gave up (lock_timeout or NOWAIT). */
export const isLockNotAvailable = (e: unknown) => pgCode(e) === '55P03';
