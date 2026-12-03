// Stage 5 contracts: E2E seeds for the takeover tracks (plan §3.9). Raw rows that satisfy every 0031 guard (the same
// shapes as packages/db/src/schema.stage5.test.ts), so each track's spec can start at its own step:
// - seedStage5Settings(db, overrides): every required takeover setting + the TAKEOVER / TAKEOVER_FUNDING checklists (TEST
//   values — not MMGC rules; MMGC has not answered). `null` skips a key (append-only settings: it stays as it was).
// - seedLenderWithAccount(db): an ACTIVE lender (approved by the OH, added by Operations) with a verified BANK account
//   (recorded by accounts1, verified by accounts2). The ciphertext is a test placeholder (never decrypted by a seed).
// - seedApprovedTakeover(db): a fresh KYC-clean customer, a SUBMITTED → APPROVED takeover (request COMPLETED) with N
//   approved lines.
// - seedPaidTakeover(db): + each line paid by a TAKEOVER_LENDER payout (prepared by accounts1, checked by accounts2, with
//   its TAKEOVER_PAYOUT posting) and money at risk OPEN (OPENED, then AMOUNT_ADDED per further line).
// - seedCollectedTakeover(db): + the runner's COLLECTION (lot owner TAKEOVER with the runner; takeover COLLECTED).
import { randomInt, randomUUID } from 'node:crypto';
import {
  and, branches, concerns, custodyEvents, customers, desc, documents, eq, goldLots, ledgerAccounts, ledgerEntries, ledgerTransactions, lenderPaymentAccounts,
  lenders, moneyAtRisk, moneyAtRiskEvents, payouts, requests, settings, staff, takeoverLenderLoans, takeovers, type Db,
} from '@mmgc/db';
import { STAGE5_TEST_CHECKLISTS, STAGE5_TEST_SETTINGS, type Stage5RequiredSettingKey } from '@mmgc/platform/testing';
import { E2E } from './fixtures';

export { STAGE5_TEST_SETTINGS };

const staffOf = async (db: Db, mobile: string) => (await db.select().from(staff).where(eq(staff.mobile, mobile)))[0]!;
const SNAPSHOT_AT = () => new Date().toISOString();
const DEVICE = 'e2e-seed-runner-device-0001';

async function save(db: Db, key: string, value: unknown, by: string) {
  const [cur] = await db.select().from(settings).where(eq(settings.key, key)).orderBy(desc(settings.version)).limit(1);
  if (cur && JSON.stringify(cur.value) === JSON.stringify(value)) return;
  await db.insert(settings).values({ key, version: (cur?.version ?? 0) + 1, value, createdBy: by });
}

/** Every Stage 5 required setting (TEST values) and the takeover checklists, saved by md1. */
export async function seedStage5Settings(db: Db, overrides: Partial<Record<Stage5RequiredSettingKey, unknown | null>> = {}): Promise<void> {
  const md = await staffOf(db, E2E.md1.mobile);
  for (const [key, base] of Object.entries(STAGE5_TEST_SETTINGS)) {
    const value = key in overrides ? overrides[key as Stage5RequiredSettingKey] : base;
    if (value === null || value === undefined) continue;
    await save(db, key, value, md.id);
  }
  const [cur] = await db.select().from(settings).where(eq(settings.key, 'documents.checklists')).orderBy(desc(settings.version)).limit(1);
  const lists = ((cur?.value ?? []) as { requestType: string }[]).filter((c) => c.requestType !== 'TAKEOVER' && c.requestType !== 'TAKEOVER_FUNDING');
  if (cur) await save(db, 'documents.checklists', [...lists, ...STAGE5_TEST_CHECKLISTS], md.id);
}

export interface SeededLender { lenderId: string; accountId: string; name: string }

export async function seedLenderWithAccount(db: Db, opts: { name?: string; isNewLender?: boolean } = {}): Promise<SeededLender> {
  const ops = await staffOf(db, E2E.operations.mobile);
  const oh = await staffOf(db, E2E.oh.mobile);
  const acc1 = await staffOf(db, E2E.accounts1.mobile);
  const acc2 = await staffOf(db, E2E.accounts2.mobile);
  const name = opts.name ?? `Test Lender ${randomInt(100_000, 999_999)}`;
  const [l] = await db.insert(lenders).values({
    kind: 'BANK', name, branchName: 'RS Puram', town: 'Coimbatore', isSource: true, isNewLender: opts.isNewLender ?? false, addedBy: ops.id,
  }).returning();
  await db.update(lenders).set({ status: 'ACTIVE', approvedBy: oh.id, approvedAt: new Date() }).where(eq(lenders.id, l!.id));
  const [a] = await db.insert(lenderPaymentAccounts).values({
    lenderId: l!.id, kind: 'BANK', holderName: name, ciphertext: 'v2.e2e-placeholder', lookupHash: randomUUID().replace(/-/g, '').padEnd(64, '0'),
    last4: String(randomInt(1000, 9999)), ifsc: 'INDB0000123', bankName: 'Indusind', proofFileKey: `lender-accounts/${l!.id}/${randomUUID()}.jpg`,
    recordedBy: acc1.id,
  }).returning();
  await db.update(lenderPaymentAccounts).set({ verifiedBy: acc2.id, verifiedAt: new Date() }).where(eq(lenderPaymentAccounts.id, a!.id));
  return { lenderId: l!.id, accountId: a!.id, name };
}

export interface SeededTakeover {
  takeoverId: string; ref: string; customerId: string; requestId: string; lineIds: string[]; lender: SeededLender; branchId: string; concernId: string;
}

/** An APPROVED takeover of a fresh customer: `lines` approved lines of ₹1,00,000 each (receipt gross 25 g, 2 items). */
export async function seedApprovedTakeover(db: Db, opts: { lines?: number; closingPaise?: bigint } = {}): Promise<SeededTakeover> {
  const ops = await staffOf(db, E2E.operations.mobile);
  const [ho] = await db.select().from(branches).where(eq(branches.code, 'HO'));
  const [grc] = await db.select().from(concerns).where(eq(concerns.code, 'GRC'));
  const n = randomInt(100_000, 999_999);
  const [c] = await db.insert(customers).values({ cid: `CID5${n}`, branchId: ho!.id, fullName: `Takeover Customer ${n}`, nameNormalised: `takeover customer ${n}` }).returning();
  const lender = await seedLenderWithAccount(db);
  const closing = opts.closingPaise ?? 10_000_000n;
  const count = opts.lines ?? 1;
  const [t] = await db.insert(takeovers).values({
    ref: `TKO${String(n)}`, customerId: c!.id, branchId: ho!.id, concernId: grc!.id, raisedBy: ops.id, expectedOutcome: 'LOAN',
  }).returning();
  const lineIds: string[] = [];
  for (let i = 1; i <= count; i++) {
    const [line] = await db.insert(takeoverLenderLoans).values({
      takeoverId: t!.id, lineNo: i, lenderId: lender.lenderId, lenderLoanNo: `E2E-${n}-${i}`, loanDate: '2026-11-01', rateBpsPerMonth: 150,
      grossMg: 25_000, netMg: 24_000, itemCount: 2, closingPaise: closing,
    }).returning();
    lineIds.push(line!.id);
  }
  const total = closing * BigInt(count);
  const [r] = await db.insert(requests).values({
    ref: `REQ5${n}`, type: 'TAKEOVER', chainVersion: 1, customerId: c!.id, branchId: ho!.id, raisedBy: ops.id, amountPaise: total,
    data: { takeoverId: t!.id, amountPaise: total.toString() }, status: 'COMPLETED', closedAt: new Date(),
  }).returning();
  await db.update(takeovers).set({
    status: 'SUBMITTED', requestId: r!.id, submittedAt: new Date(),
    settingsSnapshot: { ...seedSnapshot(), copiedAt: SNAPSHOT_AT() },
  }).where(eq(takeovers.id, t!.id));
  for (const id of lineIds) await db.update(takeoverLenderLoans).set({ approved: true, decidedAt: new Date() }).where(eq(takeoverLenderLoans.id, id));
  await db.update(takeovers).set({ status: 'APPROVED' }).where(eq(takeovers.id, t!.id));
  return { takeoverId: t!.id, ref: t!.ref, customerId: c!.id, requestId: r!.id, lineIds, lender, branchId: ho!.id, concernId: grc!.id };
}

/** The snapshot of the TEST settings (what submitTakeover would copy). */
function seedSnapshot() {
  const s = STAGE5_TEST_SETTINGS;
  return {
    estimate: s['takeover.estimate'], fee: s['takeover.fee'], gapDaysInterest: s['takeover.gapDaysInterest'], lenderCharges: s['takeover.lenderCharges'],
    overpayTolerance: s['takeover.overpayTolerance'], backOut: s['takeover.backOut'], shortfall: s['takeover.shortfall'], loanTerms: s['takeover.loanTerms'], funding: null,
  };
}

async function ensureBank(db: Db): Promise<{ id: string }> {
  const [b] = await db.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(and(eq(ledgerAccounts.code, 'BANK:E2E5')));
  if (b) return b;
  return (await db.insert(ledgerAccounts).values({ code: 'BANK:E2E5', name: 'E2E bank (Stage 5)', type: 'ASSET', kind: 'BANK', bankAccountLast4: '5555' }).returning())[0]!;
}
async function ensureReceivable(db: Db, concernId: string): Promise<{ id: string }> {
  const [b] = await db.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(eq(ledgerAccounts.code, 'TAKEOVER_RECEIVABLE:GRC'));
  if (b) return b;
  return (await db.insert(ledgerAccounts).values({ code: 'TAKEOVER_RECEIVABLE:GRC', name: 'GRC — takeover receivable', type: 'ASSET', kind: 'TAKEOVER_RECEIVABLE', concernId }).returning())[0]!;
}

export interface SeededPaidTakeover extends SeededTakeover { payoutIds: string[]; moneyAtRiskId: string }

/** + each line paid (two Accounts people) with its TAKEOVER_PAYOUT posting; money at risk OPEN (OPENED + AMOUNT_ADDED). */
export async function seedPaidTakeover(db: Db, opts: { lines?: number; closingPaise?: bigint } = {}): Promise<SeededPaidTakeover> {
  const s = await seedApprovedTakeover(db, opts);
  const acc1 = await staffOf(db, E2E.accounts1.mobile);
  const acc2 = await staffOf(db, E2E.accounts2.mobile);
  const bank = await ensureBank(db);
  const receivable = await ensureReceivable(db, s.concernId);
  const payoutIds: string[] = [];
  let marId = '';
  for (const [i, lineId] of s.lineIds.entries()) {
    const [line] = await db.select().from(takeoverLenderLoans).where(eq(takeoverLenderLoans.id, lineId));
    const amount = line!.closingPaise!;
    const [proof] = await db.insert(documents).values({
      customerId: s.customerId, type: 'PAYMENT_PROOF', category: 'PAYMENT', s3Key: `e2e/stage5/${randomUUID()}.jpg`, sha256: 'a'.repeat(64), mime: 'image/jpeg',
      sizeBytes: 10, uploadedBy: acc1.id,
    }).returning();
    const [p] = await db.insert(payouts).values({
      requestId: s.requestId, purpose: 'TAKEOVER_LENDER', beneficiaryType: 'LENDER', beneficiaryName: s.lender.name, customerId: s.customerId, branchId: s.branchId,
      amountPaise: amount, mode: 'BANK', reference: `UTRE2E${randomInt(100_000_000, 999_999_999)}`, sourceAccountId: bank.id,
      beneficiaryLenderAccountId: s.lender.accountId, takeoverLenderLoanId: lineId, preparedBy: acc1.id, proofDocumentId: proof!.id,
    }).returning();
    payoutIds.push(p!.id);
    marId = await db.transaction(async (tx) => {
      const [x] = await tx.insert(ledgerTransactions).values({
        kind: 'TAKEOVER_PAYOUT', businessDate: new Date().toISOString().slice(0, 10), narration: `Takeover ${s.ref}: lender paid`, branchId: s.branchId, concernId: s.concernId,
        sourceType: 'payout', sourceId: p!.id, takeoverId: s.takeoverId,
      }).returning();
      await tx.insert(ledgerEntries).values([
        { transactionId: x!.id, lineNo: 1, accountId: receivable.id, side: 'DR', amountPaise: amount },
        { transactionId: x!.id, lineNo: 2, accountId: bank.id, side: 'CR', amountPaise: amount },
      ]);
      await tx.update(payouts).set({ status: 'PAID', checkedBy: acc2.id, checkedAt: new Date(), ledgerTransactionId: x!.id }).where(eq(payouts.id, p!.id));
      await tx.update(takeoverLenderLoans).set({ payoutId: p!.id, paidPaise: amount, paidAt: new Date() }).where(eq(takeoverLenderLoans.id, lineId));
      const last = i === s.lineIds.length - 1;
      await tx.update(takeovers).set({ status: last ? 'PAID' : 'PAYING' }).where(eq(takeovers.id, s.takeoverId));
      if (i === 0) {
        const [m] = await tx.insert(moneyAtRisk).values({ takeoverId: s.takeoverId, kind: 'TAKEOVER', openedAt: new Date(), amountPaise: amount }).returning();
        await tx.insert(moneyAtRiskEvents).values({ moneyAtRiskId: m!.id, kind: 'OPENED', amountPaise: amount, payoutId: p!.id, actorId: acc2.id });
        return m!.id;
      }
      const [m] = await tx.select().from(moneyAtRisk).where(eq(moneyAtRisk.takeoverId, s.takeoverId));
      await tx.insert(moneyAtRiskEvents).values({ moneyAtRiskId: m!.id, kind: 'AMOUNT_ADDED', amountPaise: amount, payoutId: p!.id, actorId: acc2.id });
      await tx.update(moneyAtRisk).set({ amountPaise: m!.amountPaise + amount }).where(eq(moneyAtRisk.id, m!.id));
      return m!.id;
    });
  }
  return { ...s, payoutIds, moneyAtRiskId: marId };
}

export interface SeededCollectedTakeover extends SeededPaidTakeover { lotId: string; lotNo: string }

/** + the runner's COLLECTION at the receipt weight (lot owner TAKEOVER, with the runner); takeover COLLECTED. */
export async function seedCollectedTakeover(db: Db, opts: { lines?: number } = {}): Promise<SeededCollectedTakeover> {
  const s = await seedPaidTakeover(db, opts);
  const runner = await staffOf(db, E2E.runner.mobile);
  const gross = 25_000 * s.lineIds.length;
  const net = 24_000 * s.lineIds.length;
  const lotNo = `LOT${randomInt(100_000_000, 999_999_999)}`;
  const lotId = await db.transaction(async (tx) => {
    const [lot] = await tx.insert(goldLots).values({
      lotNo, ownerKind: 'TAKEOVER', customerId: s.customerId, branchId: s.branchId, referenceGrossMg: gross, referenceNetMg: net,
      location: 'STAFF', holderStaffId: runner.id, createdBy: runner.id, referencePhotoKeys: [`vault/gold-lots/${randomUUID()}/reference/1.jpg`],
    }).returning();
    await tx.insert(custodyEvents).values({
      lotId: lot!.id, seq: 1, kind: 'COLLECTION', fromKind: 'EXTERNAL_LENDER', toKind: 'STAFF', toStaffId: runner.id, weighedGrossMg: gross, weightSource: 'SCALE',
      referenceGrossMg: gross, referenceNetMg: net, differenceMg: 0, toleranceMg: 500, withinTolerance: true,
      photoKeys: [`vault/gold-lots/${lot!.id}/custody/${randomUUID()}/1.jpg`], deviceId: DEVICE, geoStatus: 'NOT_REQUIRED', recordedBy: runner.id,
    });
    await tx.update(goldLots).set({ lastEventSeq: 1 }).where(eq(goldLots.id, lot!.id));
    await tx.update(takeovers).set({ goldLotId: lot!.id, status: 'COLLECTED' }).where(eq(takeovers.id, s.takeoverId));
    return lot!.id;
  });
  return { ...s, lotId, lotNo };
}
