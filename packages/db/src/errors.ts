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
