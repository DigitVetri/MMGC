import 'server-only';
import { unstable_rethrow } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { isInvalidTextRepresentation } from '@mmgc/db';
import { DomainError, ValidationError, type Permission } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { requireUser, type CurrentUser } from './session';

type ActionResult<T> = { message?: string; data?: T } | void;

/** Runs a mutation and turns known errors into form state. Redirects pass through. */
export async function runAction<T = unknown>(fn: () => Promise<ActionResult<T>>): Promise<ActionState<T>> {
  try {
    const r = await fn();
    return { status: 'ok', ...(r ?? {}) };
  } catch (e) {
    unstable_rethrow(e);
    if (e instanceof ValidationError) return { status: 'error', message: e.message, fieldErrors: e.fieldErrors };
    if (e instanceof DomainError) return { status: 'error', message: e.message };
    // A value that does not fit its column (e.g. a tampered id that is not a uuid) is the caller's input, not a crash.
    if (isInvalidTextRepresentation(e)) return { status: 'error', message: (await getTranslations('common'))('invalidInput') };
    console.error('[action] unexpected error', e);
    const t = await getTranslations('common');
    return { status: 'error', message: t('unexpectedError') };
  }
}

/**
 * The standard server action: checks the signed-in user (and permission) inside runAction, so a gate
 * failure is shown as form state instead of crashing the page. Redirects (sign in, pending steps) pass through.
 */
export async function gatedAction<T = unknown>(
  gate: { permission?: Permission; allowPending?: boolean },
  fn: (user: CurrentUser) => Promise<ActionResult<T>>,
): Promise<ActionState<T>> {
  return runAction<T>(async () => fn(await requireUser({ ...gate, forAction: true })));
}

export const str = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === 'string' ? v : '';
};
export const strs = (fd: FormData, k: string) => fd.getAll(k).filter((v): v is string => typeof v === 'string');
export const bool = (fd: FormData, k: string) => fd.get(k) === 'on' || fd.get(k) === 'true';

/** An optional whole number from a hidden field (e.g. the version an editor was showing); undefined when absent. */
export function int(fd: FormData, k: string): number | undefined {
  const v = str(fd, k);
  if (v === '') return undefined;
  if (!/^\d{1,9}$/.test(v)) throw new ValidationError('The form could not be read. Reload the page and try again.');
  return Number(v);
}

export function json(fd: FormData, k: string): unknown {
  try {
    return JSON.parse(str(fd, k));
  } catch {
    throw new ValidationError('The form could not be read. Reload the page and try again.');
  }
}
