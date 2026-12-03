// Test support (M2 final fixes): an EMI loan booked through the real request → payout → bookEmiLoan path, on a business
// date in the past so instalments have fallen due. Not exported from the package index.
import { randomUUID } from 'node:crypto';
import { documents, eq, payouts, requests, type Db, type Tx } from '@mmgc/db';
import { insertTestEmiScheme } from '@mmgc/db/testing';
import { addDays, emiSchemeConfigSchema, todayIST, type EmiSchemeConfig } from '@mmgc/domain';
import { updateSetting } from '@mmgc/platform';
import { decideStep } from '@mmgc/workflow';
import { bookEmiLoan, preparePayout, submitEmiLoan } from '../index';
import type { PayoutWorld } from './payout-world';

/** A sample EMI scheme config for tests (the MD's choices in real use — none of these is MMGC's rule). */
export function testEmiConfig(over: Partial<EmiSchemeConfig> = {}): EmiSchemeConfig {
  return emiSchemeConfigSchema.parse({
    schemaVersion: 3, kind: 'EMI', method: 'REDUCING', rateBps: 1_200, rateBasis: 'REDUCING_PER_ANNUM', tenureMonths: { min: 1, max: 36 },
    emiDay: { kind: 'SAME_DAY_AS_DISBURSAL' }, firstEmi: { kind: 'ONE_MONTH_AFTER' }, brokenPeriodInterest: { kind: 'NONE' },
    rounding: { mode: 'PAISA', tieBreak: 'HALF_UP', residualOn: 'LAST_INSTALMENT' }, lateCharge: { kind: 'NONE' }, bounceCharge: { kind: 'NONE' },
    foreclosure: { allowedAfterInstalments: 0, charge: { kind: 'FIXED', paise: '100000' }, interest: 'TO_NEXT_EMI_DATE' },
    allocationOrder: ['FEES', 'INTEREST', 'PRINCIPAL'], minAmountPaise: null, maxAmountPaise: null, ...over,
  });
}

/** The settings an EMI loan needs (TEST values — required MD settings in real use). */
export async function setupEmiSettings(db: Db, w: PayoutWorld): Promise<void> {
  await updateSetting(db, w.md.actor, 'loan.series', [
    { concernCode: 'GRC', loanType: 'GOLD', prefix: 'GRC', nextNumber: 1, padding: 4 },
    { concernCode: 'GRC', loanType: 'UNSECURED', prefix: 'PL-', nextNumber: 1, padding: 3 },
  ]);
  await updateSetting(db, w.md.actor, 'approval.limits', { ohMaxPaise: '20000000' });
  await updateSetting(db, w.md.actor, 'closing.roundingTolerancePaise', '0');
}

/** An EMI_LOAN request approved and waiting at PAYOUT_PREPARE. */
export async function emiLoanAtPayout(db: Db, w: PayoutWorld, opts: { config: EmiSchemeConfig; amountPaise?: string; tenureMonths?: number }) {
  const s = await insertTestEmiScheme(db, w.concernId, 'UNSECURED', opts.config);
  const r = await submitEmiLoan(db, w.ops.actor, {
    customerId: w.customerId, loanType: 'UNSECURED', schemeId: s.schemeId, schemeVersion: 1, amountPaise: opts.amountPaise ?? '10000000',
    tenureMonths: opts.tenureMonths ?? 12, vehicle: null, checklist: [],
  });
  const v = async () => (await db.select({ v: requests.version }).from(requests).where(eq(requests.id, r.requestId)))[0]!.v;
  await decideStep(db, w.oh.actor, { requestId: r.requestId, expectedVersion: await v(), decision: 'APPROVE' });
  return { requestId: r.requestId, version: await v(), schemeId: s.schemeId };
}

/** Books an EMI loan `daysAgo` days ago (instalments fall due from one month after). */
export async function bookEmiLoanDaysAgo(
  db: Db, w: PayoutWorld, opts: { config: EmiSchemeConfig; daysAgo: number; amountPaise?: string; tenureMonths?: number; reference?: string },
): Promise<{ loanId: string; requestId: string }> {
  const at = await emiLoanAtPayout(db, w, opts);
  const [proof] = await db.insert(documents).values({
    customerId: w.customerId, type: 'PAYMENT_PROOF', category: 'PAYMENT', s3Key: `vault/customers/${w.customerId}/payout-proofs/${at.requestId}/${randomUUID()}.png`,
    sha256: randomUUID().replace(/-/g, '').padEnd(64, '0'), mime: 'image/png', sizeBytes: 10, uploadedBy: w.acc1.id,
  }).returning();
  const { payoutId } = await preparePayout(db, w.acc1.actor, {
    requestId: at.requestId, expectedVersion: at.version, purpose: 'LOAN_DISBURSAL', mode: 'BANK', sourceAccountId: w.bankAccountId,
    beneficiaryKycSecretId: w.bankSecretId, reference: opts.reference ?? `UTR${randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()}`, proofDocumentId: proof!.id,
  });
  const done = await db.transaction(async (tx) => {
    const [req] = await tx.select().from(requests).where(eq(requests.id, at.requestId));
    const [p] = await tx.select().from(payouts).where(eq(payouts.id, payoutId));
    return bookEmiLoan(tx as Tx, w.acc2.actor, { payout: p!, request: req!, businessDate: addDays(todayIST(), -opts.daysAgo), referencePhotoKeys: [] });
  });
  return { loanId: done.loanId!, requestId: at.requestId };
}
