import 'server-only';
import { unstable_rethrow } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { DomainError, ValidationError } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';

/** Runs a mutation and turns known errors into form state. Redirects pass through. */
export async function runAction<T = unknown>(
  fn: () => Promise<{ message?: string; data?: T } | void>,
): Promise<ActionState<T>> {
  try {
    const r = await fn();
    return { status: 'ok', ...(r ?? {}) };
  } catch (e) {
    unstable_rethrow(e);
    if (e instanceof ValidationError) return { status: 'error', message: e.message, fieldErrors: e.fieldErrors };
    if (e instanceof DomainError) return { status: 'error', message: e.message };
    console.error('[action] unexpected error', e);
    const t = await getTranslations('common');
    return { status: 'error', message: t('unexpectedError') };
  }
}

export const str = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === 'string' ? v : '';
};
export const strs = (fd: FormData, k: string) => fd.getAll(k).filter((v): v is string => typeof v === 'string');
export const bool = (fd: FormData, k: string) => fd.get(k) === 'on' || fd.get(k) === 'true';

export function json(fd: FormData, k: string): unknown {
  try {
    return JSON.parse(str(fd, k));
  } catch {
    throw new ValidationError('The form could not be read. Reload the page and try again.');
  }
}
