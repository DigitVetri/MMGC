// Test support (not exported from the package index). Tracks B / C wrote this as a stand-in for A's postPaymentInTx
// while it was a stub. H (3b integration): it now records the input and runs A's REAL postPaymentInTx (vi.importActual,
// so a test's vi.mock('./payments') passing through here still reaches the real body). A UPI / bank payment without a
// reference gets a fresh UTR (the real one refuses a reference used before).
import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import type { Tx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import type { PostedPayment, PostPaymentInput } from '../types-3b';

export const fakePayments: PostPaymentInput[] = [];

export async function fakePostPaymentInTx(tx: Tx, actor: Actor, raw: unknown): Promise<PostedPayment> {
  const input = raw as PostPaymentInput;
  fakePayments.push(input);
  const real = await vi.importActual<typeof import('../payments')>('../payments');
  const reference = input.mode === 'CASH' ? null : (input.reference ?? `UTR${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`);
  return real.postPaymentInTx(tx, actor, { ...input, reference });
}
