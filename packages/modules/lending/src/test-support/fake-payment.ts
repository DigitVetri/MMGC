// Test support (not exported from the package index). Tracks B / C wrote this as a stand-in for A's postPaymentInTx
// while it was a stub. H (3b integration): it now records the input and runs A's REAL postPaymentInTx (vi.importActual,
// so a test's vi.mock('./payments') passing through here still reaches the real body). I-12: it passes the input on
// unchanged — a UPI / bank payment without its reference is refused exactly as at the counter (referenceNeeded).
import { vi } from 'vitest';
import type { Tx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import type { PostedPayment, PostPaymentInput } from '../types-3b';

export const fakePayments: PostPaymentInput[] = [];

export async function fakePostPaymentInTx(tx: Tx, actor: Actor, raw: unknown): Promise<PostedPayment> {
  fakePayments.push(raw as PostPaymentInput);
  const real = await vi.importActual<typeof import('../payments')>('../payments');
  return real.postPaymentInTx(tx, actor, raw);
}
