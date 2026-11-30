import { DomainError } from './errors';

/**
 * D2: what logs may say about an error — name, first Postgres-style code in the cause chain, Next's digest and the
 * stack *frames* (file:line). Never the message (Drizzle messages hold query parameters, i.e. personal data), except
 * for our own DomainErrors, whose messages are plain English we wrote and already show to users.
 * Used by the web app (instrumentation, console redaction) and the worker.
 */
export interface ErrorSummary {
  name: string;
  code: string | null;
  digest: string | null;
  /** Stack frames only ("    at …" lines), at most 15; the first line(s) holding the message are dropped. */
  stack: string | null;
  message?: string;
}

function framesOnly(stack: unknown): string | null {
  if (typeof stack !== 'string') return null;
  const frames = stack.split('\n').filter((l) => /^\s+at /.test(l)).slice(0, 15);
  return frames.length ? frames.join('\n') : null;
}

function firstCode(e: unknown): string | null {
  let cur: unknown = e;
  for (let depth = 0; depth < 5 && typeof cur === 'object' && cur !== null; depth++) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === 'string') return code.slice(0, 40);
    cur = (cur as { cause?: unknown }).cause;
  }
  return null;
}

export function errorSummary(e: unknown): ErrorSummary {
  const digest = typeof e === 'object' && e !== null && 'digest' in e ? String((e as { digest: unknown }).digest).slice(0, 64) : null;
  const base: ErrorSummary = {
    name: e instanceof Error ? e.name : typeof e,
    code: firstCode(e),
    digest,
    stack: typeof e === 'object' && e !== null ? framesOnly((e as { stack?: unknown }).stack) : null,
  };
  return e instanceof DomainError ? { ...base, message: e.message.slice(0, 300) } : base;
}

