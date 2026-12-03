// Stage 3b track D: what the gold-purchase specs start from — what an MD and Stage 2/3a would have set up: the Stage 3b
// required settings (TEST values, not MMGC's rules), FINAL purchase consent / slip wording (decision Q4; test wording),
// today's approved 916 rate, a bank account money is paid from, and a customer with a bank account in the vault and a
// completed appraisal of a 10 g chain (916). For the accessibility matrix, a fixed customer (CID9601) also has a purchase
// waiting for its consent and one completed into stock, made through the real services. Idempotent: reruns reuse.
import { randomInt, randomUUID } from 'node:crypto';
import {
  and, appraisalGoldRates, appraisals, createDb, customers, desc, documentTemplateVersions, documents, eq, goldPurchases, goldRates, jewels, payouts,
  requests, settings, sql, staff, staffRoles, type Db,
} from '@mmgc/db';
import { todayIST } from '@mmgc/domain';
import { E2E_DATABASE_URL, E2E_ENCRYPTION_KEY, E2E_LOOKUP_KEY } from './env';
import { E2E, type E2EUser } from './fixtures';
import { seedStage3bSettings } from './stage3b-seed';

export const PURCHASE_A11Y_CID = 'CID9601';
const BANK_CODE = 'BANK:E2EPURCHASE';
const CONSENT_BODY = '## Consent to sell gold (E2E test wording)\n\nI, {{customerName}}, sell these jewels to MMGC:\n\n{{jewelTable}}\n\n{{totalNetWeight}} at {{goldRate}}.\n\n{{deductionTable}}\n\nNet paid to me: {{netPayable}}.';
const SLIP_BODY = '## Gold purchase slip (E2E test wording)\n\n{{customerName}} · {{purchaseRef}} · {{netPayable}} paid by {{payoutMode}}.';

export function purchaseDb() {
  return createDb(E2E_DATABASE_URL, { max: 2 });
}

export type SeedActor = { staffId: string; roles: string[]; branchId: string; ip: null };
export async function actorOf(db: Db, u: E2EUser): Promise<SeedActor> {
  const [s] = await db.select({ id: staff.id, branchId: staff.branchId }).from(staff).where(eq(staff.mobile, u.mobile));
  const roles = (await db.select({ role: staffRoles.role }).from(staffRoles).where(eq(staffRoles.staffId, s!.id))).map((r) => r.role);
  return { staffId: s!.id, roles, branchId: s!.branchId!, ip: null };
}

async function ensureSetting(db: Db, key: string, value: unknown, by: string): Promise<void> {
  const [cur] = await db.select().from(settings).where(eq(settings.key, key)).orderBy(desc(settings.version)).limit(1);
  if (cur && cur.value !== null) return;
  await db.insert(settings).values({ key, version: (cur?.version ?? 0) + 1, value, createdBy: by });
}

async function ensureFinalTemplate(db: Db, kind: 'PURCHASE_CONSENT' | 'PURCHASE_SLIP', body: string, mdId: string): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const rows = await db.select({ version: documentTemplateVersions.version, isDraft: documentTemplateVersions.isDraft }).from(documentTemplateVersions)
      .where(and(eq(documentTemplateVersions.kind, kind), eq(documentTemplateVersions.language, 'en'))).orderBy(desc(documentTemplateVersions.version));
    if (rows.some((r) => !r.isDraft)) return;
    await db.insert(documentTemplateVersions).values({
      kind, language: 'en', version: (rows[0]?.version ?? 0) + 1, body, isDraft: false, note: 'E2E final wording', createdBy: mdId,
    }).onConflictDoNothing();
  }
}

export interface PurchaseWorld {
  md: SeedActor; ops: SeedActor; oh: SeedActor; acc1: SeedActor; acc2: SeedActor;
  /** Today's approved 916 rate (paise a gram) the purchase is valued at. */
  ratePaisePerGram: bigint;
  bankAccountId: string;
}

/** Settings, wording, today's rate, the bank account (shared by both specs). */
export async function seedPurchaseWorld(db: Db): Promise<PurchaseWorld> {
  process.env.APP_ENCRYPTION_KEY ??= E2E_ENCRYPTION_KEY;
  process.env.APP_LOOKUP_KEY ??= E2E_LOOKUP_KEY;
  const { ensureAccount, ensureBranchCashAccount } = await import('@mmgc/ledger');
  const { approvedGoldRatesOn } = await import('@mmgc/lending');
  const [md, ops, oh, acc1, acc2] = await Promise.all([E2E.md1, E2E.operations, E2E.oh, E2E.accounts1, E2E.accounts2].map((u) => actorOf(db, u)));
  await seedStage3bSettings(db);
  await ensureSetting(db, 'appraisal.maxRateAgeDays', 3, md!.staffId);
  await ensureFinalTemplate(db, 'PURCHASE_CONSENT', CONSENT_BODY, md!.staffId);
  await ensureFinalTemplate(db, 'PURCHASE_SLIP', SLIP_BODY, md!.staffId);
  const today = todayIST();
  if ((await approvedGoldRatesOn(db, today, [916])).length === 0) {
    await db.insert(goldRates).values({ rateDate: today, purity: 916, ratePaisePerGram: 720_000n, status: 'APPROVED', proposedBy: acc1!.staffId, decidedBy: md!.staffId, decidedAt: new Date() });
  }
  const [rate] = await approvedGoldRatesOn(db, today, [916]);
  await ensureBranchCashAccount(db, ops!.branchId);
  const bank = await ensureAccount(db, { code: BANK_CODE, name: 'Purchase current account', type: 'ASSET', kind: 'BANK', bankName: 'IOB', bankAccountLast4: '6611' });
  return { md: md!, ops: ops!, oh: oh!, acc1: acc1!, acc2: acc2!, ratePaisePerGram: rate!.ratePaisePerGram, bankAccountId: bank.id };
}

/** A customer (fresh CID unless given) with a bank account in the vault. */
export async function seedSeller(db: Db, w: PurchaseWorld, cid = `CID${randomInt(1_000_000, 9_999_999)}`): Promise<{ customerId: string; cid: string; name: string }> {
  const { storeKycSecret } = await import('@mmgc/customers');
  const [found] = await db.select({ id: customers.id, name: customers.fullName }).from(customers).where(eq(customers.cid, cid));
  if (found) return { customerId: found.id, cid, name: found.name };
  const name = `Selvi Seller ${cid.slice(-4)}`;
  const [c] = await db.insert(customers).values({
    cid, branchId: w.ops.branchId, fullName: name, nameNormalised: name.toLowerCase(), preferredLanguage: 'en', address: '12 Bazaar Street, Coimbatore', pincode: '641001',
  }).returning();
  await storeKycSecret(db, w.ops as never, { customerId: c!.id, kind: 'BANK_ACCOUNT', value: `50100${randomInt(100_000, 999_999)}`, ifsc: 'HDFC0001234', bankName: 'HDFC Bank' });
  return { customerId: c!.id, cid, name };
}

/** A COMPLETED appraisal of one 10 g chain (916), valued at today's approved rate. */
export async function seedAppraisal(db: Db, w: PurchaseWorld, customerId: string): Promise<string> {
  const appraiser = await actorOf(db, E2E.viewAppraiser);
  const today = todayIST();
  const [rate] = await db.select({ id: goldRates.id }).from(goldRates)
    .where(and(eq(goldRates.rateDate, today), eq(goldRates.purity, 916), eq(goldRates.status, 'APPROVED'))).orderBy(desc(goldRates.decidedAt)).limit(1);
  const [a] = await db.insert(appraisals).values({ customerId, branchId: w.ops.branchId, appraiserStaffId: appraiser.staffId, requestedBy: w.ops.staffId }).returning();
  await db.insert(jewels).values({
    appraisalId: a!.id, lineNo: 1, description: 'Chain', category: 'CHAIN', grossMg: 10_400, stoneMg: 400, netMg: 10_000, testedPurityPpt: 916, purityPpt: 916,
    testMethod: 'XRF', createdBy: appraiser.staffId, photoKeys: [`vault/appraisals/${a!.id}/jewels/x/1.png`],
  });
  await db.insert(appraisalGoldRates).values({ appraisalId: a!.id, purity: 916, goldRateId: rate!.id });
  const value = w.ratePaisePerGram * 10n;
  await db.update(appraisals).set({
    status: 'COMPLETED', completedAt: new Date(), rateDate: today, totalNetMg: 10_000, metalValuePaise: value,
    valuation: { rateDate: today, byPurity: [{ purityPpt: 916, netMg: 10_000, goldRateId: rate!.id, ratePaisePerGram: w.ratePaisePerGram.toString(), valuePaise: value.toString() }], totalNetMg: 10_000, metalValuePaise: value.toString() },
    eligibility: { schemes: [], bestFitRule: null, bestFit: null },
  }).where(eq(appraisals.id, a!.id));
  return a!.id;
}

/**
 * Accounts 1 prepares the GOLD_PURCHASE payout (bank transfer to the customer's own account, with a proof), through the
 * service. The shared payout screen's prepare action still sends purpose LOAN_DISBURSAL for every request (3a's file —
 * reported to integration H in the D report), so the journey prepares here and Accounts 2 checks it on the screen.
 */
export async function preparePurchasePayout(db: Db, w: PurchaseWorld, requestId: string, customerId: string): Promise<string> {
  const { preparePayout } = await import('@mmgc/lending');
  const [r] = await db.select({ version: requests.version }).from(requests).where(eq(requests.id, requestId));
  const [proof] = await db.insert(documents).values({
    customerId, type: 'PAYMENT_PROOF', category: 'PAYMENT', s3Key: `vault/customers/${customerId}/payout-proofs/${requestId}/${randomUUID()}.png`,
    sha256: randomUUID().replace(/-/g, '').padEnd(64, 'e'), mime: 'image/png', sizeBytes: 10, uploadedBy: w.acc1.staffId,
  }).returning();
  const [secret] = await db.execute<{ id: string }>(sql`SELECT id FROM kyc_secrets WHERE customer_id = ${customerId} AND kind = 'BANK_ACCOUNT' AND superseded_at IS NULL LIMIT 1`).then((x) => x.rows);
  const { payoutId } = await preparePayout(db, w.acc1 as never, {
    requestId, expectedVersion: r!.version, purpose: 'GOLD_PURCHASE', mode: 'BANK', sourceAccountId: w.bankAccountId, beneficiaryKycSecretId: secret!.id,
    reference: `UTR${String(Date.now()).slice(-9)}${randomInt(10, 99)}`, proofDocumentId: proof!.id,
  });
  return payoutId;
}

export interface PurchaseA11ySeed { customerId: string; cid: string; appraisalId: string; draftId: string; completedId: string }

/**
 * The accessibility matrix's data (CID9601): an unused appraisal (the figures screen), a purchase waiting for its consent
 * and one completed into stock — through the real services (start → consent by Operations, confirmed by the OH → sent →
 * the MD approves → Accounts 1 prepares, Accounts 2 checks). Reuses what an earlier run made.
 */
export async function seedPurchaseA11y(db: Db): Promise<PurchaseA11ySeed> {
  const lending = await import('@mmgc/lending');
  const { decideStep } = await import('@mmgc/workflow');
  const w = await seedPurchaseWorld(db);
  const seller = await seedSeller(db, w, PURCHASE_A11Y_CID);
  const mine = await db.select().from(goldPurchases).where(eq(goldPurchases.customerId, seller.customerId)).orderBy(desc(goldPurchases.createdAt));
  const [freeAppraisal] = await db.select({ id: appraisals.id }).from(appraisals).where(and(eq(appraisals.customerId, seller.customerId), eq(appraisals.status, 'COMPLETED')));
  const appraisalId = freeAppraisal?.id ?? await seedAppraisal(db, w, seller.customerId);
  let draft = mine.find((p) => p.status === 'DRAFT');
  if (!draft) {
    const { purchaseId } = await lending.startPurchase(db, w.ops as never, { source: 'FRESH_APPRAISAL', customerId: seller.customerId, appraisalId: await seedAppraisal(db, w, seller.customerId) });
    draft = (await db.select().from(goldPurchases).where(eq(goldPurchases.id, purchaseId)))[0]!;
  }
  let done = mine.find((p) => p.status === 'COMPLETED');
  if (!done) {
    const { purchaseId } = await lending.startPurchase(db, w.ops as never, { source: 'FRESH_APPRAISAL', customerId: seller.customerId, appraisalId: await seedAppraisal(db, w, seller.customerId) });
    const [photo] = await db.insert(documents).values({
      customerId: seller.customerId, type: 'PURCHASE_CONSENT', category: 'GOLD', s3Key: `${lending.consentPhotoPrefix(seller.customerId, purchaseId)}${randomUUID()}.png`,
      sha256: randomUUID().replace(/-/g, '').padEnd(64, 'f'), mime: 'image/png', sizeBytes: 10, uploadedBy: w.ops.staffId,
    }).returning();
    await lending.recordConsent(db, w.ops as never, { purchaseId, documentId: photo!.id, expectedVersion: 1 });
    await lending.confirmConsent(db, w.oh as never, { purchaseId, expectedVersion: 2 });
    const { requestId } = await lending.submitPurchase(db, w.ops as never, { purchaseId, expectedVersion: 3 });
    const version = async () => (await db.select({ v: requests.version }).from(requests).where(eq(requests.id, requestId)))[0]!.v;
    await decideStep(db, w.md as never, { requestId, expectedVersion: await version(), decision: 'APPROVE' });
    const payoutId = await preparePurchasePayout(db, w, requestId, seller.customerId);
    const [p] = await db.select({ version: payouts.version }).from(payouts).where(eq(payouts.id, payoutId));
    await lending.checkPayout(db, w.acc2 as never, { payoutId, expectedVersion: p!.version });
    done = (await db.select().from(goldPurchases).where(eq(goldPurchases.id, purchaseId)))[0]!;
  }
  return { customerId: seller.customerId, cid: seller.cid, appraisalId, draftId: draft.id, completedId: done.id };
}
