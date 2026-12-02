// Test support for track B (top-up, renewal). Not exported from the package index. A gold loan booked through 3a's
// real booking (bookGoldLoan) on a past business date, so interest has accrued, under a scheme with the provisional
// standard choices (TEST_SCHEME_CONFIG_V2_MMGC) whose eligibility is bound by the LTV (so it moves with the gold rate).
import { addTemplateVersion } from '@mmgc/pdf';
import { addDays, todayIST } from '@mmgc/domain';
import { TEST_SCHEME_CONFIG_V2_MMGC, insertTestScheme } from '@mmgc/db/testing';
import { and, desc, documentTemplateVersions, eq, goldRates, type Db, type Tx } from '@mmgc/db';
import { updateSetting } from '@mmgc/platform';
import { saveStage3bTestSettings } from '@mmgc/platform/testing';
import { bookGoldLoan } from '../booking';
import { preparePayout } from '../payout';
import { goldLoanAtPayout, setupPayoutWorld, type PayoutWorld } from './payout-world';

/** 3% a month, LTV 75 %, ₹10,000 a gram for 916 (so value × LTV binds), 12 months — TEST values, not MMGC's rules. */
export const TOPUP_SCHEME_CONFIG = { ...TEST_SCHEME_CONFIG_V2_MMGC, loanPerGramPaise: { '916': '1000000' } } as const;

export const TODAY = todayIST();

export const ADDENDUM_BODY = '## Top-up addendum\n\nLoan {{loanNo}} of {{customerName}} is topped up by {{topUpAmount}} on {{topUpDate}}.\n\n{{schemeTerms}}';

/** Appends a FINAL English TOPUP_ADDENDUM version (as an MD). */
export async function publishFinalAddendum(db: Db, w: PayoutWorld): Promise<void> {
  const [cur] = await db.select({ version: documentTemplateVersions.version }).from(documentTemplateVersions)
    .where(and(eq(documentTemplateVersions.kind, 'TOPUP_ADDENDUM'), eq(documentTemplateVersions.language, 'en')))
    .orderBy(desc(documentTemplateVersions.version)).limit(1);
  await addTemplateVersion(db, w.md.actor, { kind: 'TOPUP_ADDENDUM', language: 'en', body: ADDENDUM_BODY, isDraft: false, expectedVersion: cur?.version ?? 0 });
}

/** A world with every 3b test setting saved, the approval limit, a FINAL addendum, and the top-up scheme. */
export async function setupTopUpWorld(db: Db, opts: { addendum?: boolean; settings?: boolean } = {}): Promise<PayoutWorld> {
  const w = await setupPayoutWorld(db);
  w.scheme = await insertTestScheme(db, w.concernId, TOPUP_SCHEME_CONFIG);
  await updateSetting(db, w.md.actor, 'approval.limits', { ohMaxPaise: '20000000' });
  // TEST value: cash loans up to ₹2,00,000 (the default ₹20,000 block would push every test loan to bank transfers).
  await updateSetting(db, w.md.actor, 'cash.limits', { receiptBlockAtPaise: '20000000', loanCashBlockAtPaise: '20000000' });
  if (opts.settings !== false) await saveStage3bTestSettings(db, w.md.id);
  if (opts.addendum !== false) await publishFinalAddendum(db, w);
  return w;
}

/** Approves a 916 rate for `rateDate` (as an MD; always a new row, so the latest decision wins). */
export async function approveRate(db: Db, w: PayoutWorld, rateDate: string, ratePaisePerGram: bigint): Promise<string> {
  const [r] = await db.insert(goldRates).values({
    rateDate, purity: 916, ratePaisePerGram, status: 'APPROVED', proposedBy: w.acc1.id, decidedBy: w.md.id, decidedAt: new Date(),
  }).returning();
  return r!.id;
}

/**
 * A ₹`amountPaise` gold loan on two 916 jewels (14 g net) booked through bookGoldLoan on `loanDate` (CASH payout).
 * The 3a request stays at its PAYOUT_CHECK step and its payout PREPARED (the tests need the loan on a past date, which
 * checkPayout cannot give — it books today).
 */
export async function bookTestLoan(db: Db, w: PayoutWorld, o: { amountPaise: bigint; loanDate: string; customerId?: string }): Promise<{ loanId: string; subHead: string; lotId: string }> {
  const g = await goldLoanAtPayout(db, w, { amountPaise: o.amountPaise, customerId: o.customerId });
  const { payoutId } = await preparePayout(db, w.acc1.actor, {
    requestId: g.requestId, expectedVersion: g.version, purpose: 'LOAN_DISBURSAL', mode: 'CASH', sourceAccountId: w.cashAccountId,
  });
  const booked = await db.transaction((tx) => bookGoldLoan(tx as Tx, w.acc2.actor, { requestId: g.requestId, payoutId, businessDate: o.loanDate, referencePhotoKeys: ['vault/gold-lots/test/reference/1.webp'] }));
  return { loanId: booked.loanId, subHead: booked.subHead, lotId: booked.goldLotId };
}

export const daysAgo = (n: number) => addDays(TODAY, -n);

export { recognitionStandIn } from './recognition-stand-in';
