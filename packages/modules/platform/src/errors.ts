import type { ZodType } from 'zod';

export class DomainError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class ValidationError extends DomainError {
  constructor(message: string, public readonly fieldErrors: Record<string, string> = {}) {
    super('VALIDATION', message);
  }
}

export class ForbiddenError extends DomainError {
  constructor(message = 'You do not have permission to do this.') {
    super('FORBIDDEN', message);
  }
}

export class NotFoundError extends DomainError {
  constructor(message = 'This record was not found. It may have been removed.') {
    super('NOT_FOUND', message);
  }
}

export class ConflictError extends DomainError {
  constructor(message: string) {
    super('CONFLICT', message);
  }
}

/**
 * withIdempotency: another request with the same key is still running (final review I2). A ConflictError for every
 * caller that treats it as one; upload routes answer it with 503 + Retry-After, since it is "try again", not a refusal.
 */
export class IdempotencyBusyError extends ConflictError {
  constructor() {
    super('This is still being saved. Wait a moment, then reload the page.');
  }
}

/** Optimistic-concurrency failure: the record changed after the editor opened it. */
export class StaleEditError extends ConflictError {
  constructor() {
    super('Someone else changed this since you opened it. Reload to see the latest, then try again.');
  }
}

export class TwoPersonViolation extends DomainError {
  constructor(what: string) {
    super('TWO_PERSON', `The same person cannot ${what}. Ask a colleague to do the second step.`);
  }
}

/** Validates untrusted input; throws ValidationError with one message per field. */
export function parseInput<T>(schema: ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (r.success) return r.data;
  const fieldErrors: Record<string, string> = {};
  for (const issue of r.error.issues) {
    const key = issue.path.join('.') || '_';
    fieldErrors[key] ??= issue.message;
  }
  throw new ValidationError('Please correct the highlighted fields.', fieldErrors);
}
