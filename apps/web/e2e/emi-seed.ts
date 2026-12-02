// Stage 3b track E: what the EMI specs start from — a customer with a bank account in the vault and a vehicle insurance
// document (expiry date), the GRC bike loan series, a FINAL agreement, a bank account money is paid from, a seeded EMI
// bike scheme (sample rules, not MMGC's), and a bike loan booked 75 days ago with EMI 1 paid (EMI 2 late) — booked
// through the real services (submit → OH approves → Accounts 1 prepares → booked as of that day), its payment written as
// A's counter service writes it (A's service is wired by integration H). Idempotent: reruns reuse what exists.
import { randomUUID } from 'node:crypto';
import {
  and, createDb, customers, desc, documents, eq, loans, payouts, requests, schemeVersions, schemes, settings, sql, staff, staffRoles, type Db, type Tx,
} from '@mmgc/db';
import { accountCode, addDays, todayIST } from '@mmgc/domain';
import { E2E_DATABASE_URL, E2E_ENCRYPTION_KEY, E2E_LOOKUP_KEY } from './env';
import { E2E, type E2EUser } from './fixtures';
import { ensureFinalAgreement } from './agreement-seed';

export const EMI_CID = 'CID00090401';
export const EMI_SCHEME_CODE = 'E2EBIKE';
export const EMI_SCHEME_CONFIG = {
  schemaVersion: 3, kind: 'EMI', method: 'REDUCING', rateBps: 1200, rateBasis: 'REDUCING_PER_ANNUM', tenureMonths: { min: 3, max: 36 },
  emiDay: { kind: 'SAME_DAY_AS_DISBURSAL' }, firstEmi: { kind: 'ONE_MONTH_AFTER' }, brokenPeriodInterest: { kind: 'NONE' },
  rounding: { mode: 'PAISA', tieBreak: 'HALF_UP', residualOn: 'LAST_INSTALMENT' },
  lateCharge: { kind: 'FIXED_PER_INSTALMENT', paise: '50000', graceDays: 3 }, bounceCharge: { kind: 'NONE' },
  foreclosure: { allowedAfterInstalments: 0, charge: { kind: 'PERCENT_OF_OUTSTANDING', bps: 200 }, interest: 'TO_NEXT_EMI_DATE' },
  allocationOrder: ['FEES', 'INTEREST', 'PRINCIPAL'], minAmountPaise: null, maxAmountPaise: '50000000',
} as const;

export interface EmiSeed {
  customerId: string;
  cid: string;
  schemeId: string;
  insuranceDocId: string;
  /** The bike loan booked 75 days ago (EMI 1 paid, EMI 2 late). */
  pastLoanId: string;
  pastSubHead: string;
}

export function emiDb() {
  return createDb(E2E_DATABASE_URL, { max: 2 });
}

async function actorOf(db: Db, u: E2EUser) {
  const [s] = await db.select({ id: staff.id, branchId: staff.branchId }).from(staff).where(eq(staff.mobile, u.mobile));
  const roles = (await db.select({ role: staffRoles.role }).from(staffRoles).where(eq(staffRoles.staffId, s!.id))).map((r) => r.role);
  return { staffId: s!.id, roles, branchId: s!.branchId, ip: null };
}

export async function seedEmi(db: Db): Promise<EmiSeed> {
  process.env.APP_ENCRYPTION_KEY ??= E2E_ENCRYPTION_KEY;
  process.env.APP_LOOKUP_KEY ??= E2E_LOOKUP_KEY;
  const { storeKycSecret } = await import('@mmgc/customers');
  const { ensureAccount, ensureBranchCashAccount, post } = await import('@mmgc/ledger');
  const lending = await import('@mmgc/lending');
  const { decideStep } = await import('@mmgc/workflow');
  const md = await actorOf(db, E2E.md1);
  const ops = await actorOf(db, E2E.operations);
  const oh = await actorOf(db, E2E.oh);
  const acc1 = await actorOf(db, E2E.accounts1);
  const acc2 = await actorOf(db, E2E.accounts2);
  const [concern] = await db.execute<{ id: string }>(sql`SELECT id FROM concerns WHERE code = 'GRC'`).then((r) => r.rows);

  // GRC's bike series, added to whatever other specs saved.
  const [series] = await db.select().from(settings).where(eq(settings.key, 'loan.series')).orderBy(desc(settings.version)).limit(1);
  const list = (series?.value ?? []) as { concernCode: string; loanType: string }[];
  if (!list.some((x) => x.concernCode === 'GRC' && x.loanType === 'BIKE')) {
    await db.insert(settings).values({
      key: 'loan.series', version: (series?.version ?? 0) + 1, createdBy: md.staffId,
      value: [...list, { concernCode: 'GRC', loanType: 'BIKE', prefix: 'BIKE-', nextNumber: 1, padding: 4 }],
    });
  }
  await ensureFinalAgreement(db, md.staffId);
  await ensureBranchCashAccount(db, ops.branchId);
  await ensureAccount(db, { code: 'BANK:E2EEMI', name: 'EMI current account', type: 'ASSET', kind: 'BANK', bankName: 'IOB', bankAccountLast4: '7788' });

  let [c] = await db.select({ id: customers.id }).from(customers).where(eq(customers.cid, EMI_CID));
  if (!c) {
    c = (await db.insert(customers).values({
      cid: EMI_CID, branchId: ops.branchId, fullName: 'Murugan Bike', nameNormalised: 'murugan bike', preferredLanguage: 'en', address: '9 Mill Road, Coimbatore', pincode: '641002',
    }).returning())[0]!;
    await storeKycSecret(db, ops, { customerId: c.id, kind: 'BANK_ACCOUNT', value: '50100765432', ifsc: 'HDFC0001234', bankName: 'HDFC Bank' });
  }
  let [doc] = await db.select({ id: documents.id }).from(documents).where(and(eq(documents.customerId, c.id), eq(documents.type, 'VEHICLE_INSURANCE')));
  doc ??= (await db.insert(documents).values({
    customerId: c.id, type: 'VEHICLE_INSURANCE', category: 'VEHICLE', s3Key: `vault/customers/${c.id}/documents/${randomUUID()}.pdf`, sha256: 'c'.repeat(64),
    mime: 'application/pdf', sizeBytes: 10, uploadedBy: ops.staffId, expiryDate: addDays(todayIST(), 300),
  }).returning())[0]!;
  let [s] = await db.select({ id: schemes.id }).from(schemes).where(eq(schemes.code, EMI_SCHEME_CODE));
  if (!s) {
    s = (await db.insert(schemes).values({ code: EMI_SCHEME_CODE, name: 'E2E bike 12%', concernId: concern!.id, loanType: 'BIKE' }).returning())[0]!;
    await db.insert(schemeVersions).values({ schemeId: s.id, version: 1, config: EMI_SCHEME_CONFIG });
  }

  // The bike loan booked 75 days ago (one per customer and day of seeding: reuse it when there).
  let [past] = await db.select({ id: loans.id, subHead: loans.subHead }).from(loans).where(and(eq(loans.customerId, c.id), eq(loans.schemeId, s.id), eq(loans.status, 'OPEN')));
  if (!past) {
    const reg = `TN38EM${String(Date.now()).slice(-4)}`;
    const r = await lending.submitEmiLoan(db, ops, {
      customerId: c.id, loanType: 'BIKE', schemeId: s.id, schemeVersion: 1, amountPaise: '10000000', tenureMonths: 12, checklist: [],
      vehicle: { details: { regNo: reg, make: 'Bajaj', model: 'Pulsar', year: 2024, chassisNo: 'MD2A11CZ9PCA12345', engineNo: 'DHZCPA12345', hypothecationNoted: false, insuranceExpiry: null, location: null }, insuranceDocumentId: doc.id },
    });
    const version = async () => (await db.select({ v: requests.version }).from(requests).where(eq(requests.id, r.requestId)))[0]!.v;
    await decideStep(db, oh, { requestId: r.requestId, expectedVersion: await version(), decision: 'APPROVE' });
    const [proof] = await db.insert(documents).values({
      customerId: c.id, type: 'PAYMENT_PROOF', category: 'PAYMENT', s3Key: `vault/customers/${c.id}/payout-proofs/${r.requestId}/${randomUUID()}.png`,
      sha256: randomUUID().replace(/-/g, '').padEnd(64, 'd'), mime: 'image/png', sizeBytes: 10, uploadedBy: acc1.staffId,
    }).returning();
    const [secret] = await db.execute<{ id: string }>(sql`SELECT id FROM kyc_secrets WHERE customer_id = ${c.id} AND kind = 'BANK_ACCOUNT' AND superseded_at IS NULL LIMIT 1`).then((x) => x.rows);
    const [bank] = await db.execute<{ id: string }>(sql`SELECT id FROM ledger_accounts WHERE code = 'BANK:E2EEMI'`).then((x) => x.rows);
    const { payoutId } = await lending.preparePayout(db, acc1, {
      requestId: r.requestId, expectedVersion: await version(), purpose: 'LOAN_DISBURSAL', mode: 'BANK', sourceAccountId: bank!.id,
      beneficiaryKycSecretId: secret!.id, reference: `UTR${String(Date.now()).slice(-9)}`, proofDocumentId: proof!.id,
    });
    const booked = await db.transaction(async (tx) => {
      const [req] = await tx.select().from(requests).where(eq(requests.id, r.requestId));
      const [p] = await tx.select().from(payouts).where(eq(payouts.id, payoutId));
      return lending.bookEmiLoan(tx as Tx, acc2, { payout: p!, request: req!, businessDate: addDays(todayIST(), -75), referencePhotoKeys: [] });
    });
    past = { id: booked.loanId!, subHead: (booked as { subHead: string }).subHead };
    // EMI 1 paid today, split as the counter splits it (charges first: both ₹500 late charges, then EMI 1's interest and
    // principal) — EMI 2 stays overdue.
    const view = (await lending.emiSchedule(db, ops, past.id))!;
    const one = view.instalments[0]!;
    await seedEmiPayment(db, post, past.id, ops, { fees: 100_000n, interest: one.interestPaise, principal: one.principalPaise });
  }
  return { customerId: c.id, cid: EMI_CID, schemeId: s.id, insuranceDocId: doc.id, pastLoanId: past.id, pastSubHead: past.subHead };
}

/** A counter payment as A's postPaymentInTx writes it (event → posting → receipt row), dated today. */
async function seedEmiPayment(
  db: Db, post: typeof import('@mmgc/ledger').post, loanId: string, actor: { staffId: string; roles: readonly string[]; branchId: string; ip: null },
  split: { fees: bigint; interest: bigint; principal: bigint },
) {
  const amount = split.fees + split.interest + split.principal;
  const today = todayIST();
  await db.transaction(async (tx) => {
    const [l] = await tx.select().from(loans).where(eq(loans.id, loanId));
    const seq = ((await tx.execute(sql`SELECT coalesce(max(seq), 0) + 1 AS seq FROM loan_events WHERE loan_id = ${loanId}`)).rows as { seq: number }[])[0]!.seq;
    const paymentId = randomUUID();
    const ev = (await tx.execute<{ id: string }>(sql`INSERT INTO loan_events (loan_id, seq, kind, event_date, principal_paise, interest_paise, created_by, payload)
      VALUES (${loanId}, ${Number(seq)}, 'PAYMENT', ${today}, ${split.principal.toString()}, ${split.interest.toString()}, ${actor.staffId}, ${JSON.stringify({
        paymentId, mode: 'CASH', amountPaise: amount.toString(), excessPaise: '0', excessHandling: 'NONE',
        split: { feesPaise: split.fees.toString(), interestPaise: split.interest.toString(), principalPaise: split.principal.toString() },
      })}::jsonb) RETURNING id`)).rows[0]!;
    const [cust] = await tx.execute<{ branch_id: string }>(sql`SELECT branch_id FROM customers WHERE id = ${l!.customerId}`).then((x) => x.rows);
    const [branch] = await tx.execute<{ code: string }>(sql`SELECT code FROM branches WHERE id = ${cust!.branch_id}`).then((x) => x.rows);
    const cr = (code: string, a: bigint) => (a > 0n ? [{ accountCode: code, side: 'CR' as const, amountPaise: a, loanId, memo: null }] : []);
    const posted = await post(tx, actor as never, {
      kind: 'PAYMENT', businessDate: today, narration: 'E2E seeded EMI payment', branchId: cust!.branch_id, concernId: l!.concernId, loanId, source: { type: 'payment', id: paymentId },
      entries: [{ accountCode: accountCode.cash(branch!.code), side: 'DR', amountPaise: amount, loanId, memo: null },
        ...cr(accountCode.feeReceivable('GRC', l!.type), split.fees), ...cr(accountCode.interestReceivable('GRC', l!.type), split.interest),
        ...cr(accountCode.loanPrincipal('GRC', l!.type), split.principal)],
    });
    await tx.execute(sql`INSERT INTO payments (id, receipt_no, concern_id, loan_id, customer_id, branch_id, business_date, mode, amount_paise, interest_paise, penal_paise,
      principal_paise, fees_paise, excess_paise, received_by, loan_event_id, ledger_transaction_id)
      VALUES (${paymentId}, ${`GRC-R9${String(Date.now()).slice(-6)}`}, ${l!.concernId}, ${loanId}, ${l!.customerId}, ${cust!.branch_id}, ${today}, 'CASH',
        ${amount.toString()}, ${split.interest.toString()}, 0, ${split.principal.toString()}, ${split.fees.toString()}, 0, ${actor.staffId}, ${ev.id}, ${posted.transactionId})`);
  });
}
