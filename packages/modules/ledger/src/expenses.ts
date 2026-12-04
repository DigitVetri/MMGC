// Stage 8 · D — expenses and vendors (PDF §13.1 "Expenses and petty cash: office expenses, vendor payments and petty cash
// with approvals, so profit per concern is complete").
//   expense head = a ledger account of type EXPENSE (code EXPENSE:<NAME>), added by an MD;
//   vendor       = added by one Accounts person, verified by another (DB) before a bill can name it;
//   expense      = bill photo always; the same vendor + bill no. + amount never twice (DB); approved at the level its
//                  amount needs (expenses.approvals: Accounts Head / OH / MD; a higher level may approve a lower band), never
//                  by the submitter (DB); paid by Accounts from a cash, bank or IPM account (posted EXPENSE: Dr head, Cr money).
import { z } from 'zod';
import { and, eq, expenses, isUniqueViolation, ledgerAccounts, sql, vendors, type DbOrTx } from '@mmgc/db';
import { expenseApprover, financialYearStart, formatINR, tdsForPayment, todayIST, type ExpenseApprover } from '@mmgc/domain';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, assertDifferentPeople, getSetting, isAccountsHead, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { ensureAccount, post } from './post';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const paise = z.union([z.string().regex(/^[1-9][0-9]{0,14}$/), z.bigint().positive()]).transform((v) => BigInt(v));
export const EXPENSE_BILL_KEY = /^expenses\/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$/;

/** expenses.heads — an MD adds an expense head (an EXPENSE ledger account). */
export async function addExpenseHead(db: DbOrTx, actor: Actor, input: { name: string }) {
  assertCan(actor, 'expenses.heads');
  const v = parseInput(z.object({ name: z.string().trim().min(2).max(80) }), input);
  const code = `EXPENSE:${v.name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '')}`;
  return db.transaction(async (tx) => {
    const { id } = await ensureAccount(tx, { code, name: v.name, type: 'EXPENSE', kind: 'OTHER' });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'expenses.head_added', entityType: 'ledger_account', entityId: id, after: { code, name: v.name }, ip: actor.ip });
    return { accountId: id };
  });
}

export async function listExpenseHeads(db: DbOrTx): Promise<{ id: string; name: string; code: string }[]> {
  return (await db.execute(sql`SELECT id, name, code FROM ledger_accounts WHERE type = 'EXPENSE' AND kind = 'OTHER' AND active AND code LIKE 'EXPENSE:%' ORDER BY name`)).rows as never;
}

const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/;

/** vendors.manage — add a vendor (another Accounts person verifies it). */
export async function addVendor(db: DbOrTx, actor: Actor, input: { name: string; pan?: string | null; gstin?: string | null; phone?: string | null; tdsSection?: string | null }) {
  assertCan(actor, 'vendors.manage');
  const v = parseInput(z.object({
    name: z.string().trim().min(2).max(120),
    pan: z.string().trim().toUpperCase().regex(PAN, 'Enter a valid PAN').nullish(),
    gstin: z.string().trim().toUpperCase().regex(GSTIN, 'Enter a valid GSTIN').nullish(),
    phone: z.string().trim().regex(/^[6-9][0-9]{9}$/, 'Enter a 10-digit mobile number').nullish(),
    tdsSection: z.string().trim().toUpperCase().min(2).max(12).nullish(),
  }), input);
  if (v.tdsSection) {
    const tds = await getSetting(db, 'tds.payments');
    if (!tds) throw new ValidationError('The CA must set the TDS sections and rates for vendor payments, in Settings.');
    if (!tds.sections.some((s) => s.code.toUpperCase() === v.tdsSection)) throw new ValidationError(`TDS section ${v.tdsSection} is not in the TDS settings.`);
  }
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx.insert(vendors).values({ name: v.name, pan: v.pan ?? null, gstin: v.gstin ?? null, phone: v.phone ?? null, tdsSection: v.tdsSection ?? null, addedBy: actor.staffId }).returning();
      await recordAudit(tx, { actorStaffId: actor.staffId, action: 'vendor.added', entityType: 'vendor', entityId: row!.id, after: { name: v.name }, ip: actor.ip });
      return { vendorId: row!.id };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('A vendor with this name already exists.');
    throw e;
  }
}

/** vendors.manage — a different Accounts person verifies the vendor's details. */
export async function verifyVendor(db: DbOrTx, actor: Actor, input: { vendorId: string }) {
  assertCan(actor, 'vendors.manage');
  const v = parseInput(z.object({ vendorId: uuid }), input);
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(vendors).where(eq(vendors.id, v.vendorId)).for('update');
    if (!row) throw new NotFoundError('This vendor was not found.');
    if (row.verifiedBy) throw new ConflictError('This vendor is already verified.');
    assertDifferentPeople(row.addedBy, actor.staffId, 'adding and verifying a vendor');
    await tx.update(vendors).set({ verifiedBy: actor.staffId, verifiedAt: new Date() }).where(eq(vendors.id, row.id));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'vendor.verified', entityType: 'vendor', entityId: row.id, after: {}, ip: actor.ip });
  });
}

const submitSchema = z.object({
  vendorId: uuid.nullish(), headAccountId: uuid, branchId: uuid, concernId: uuid.nullish(), billNo: z.string().trim().max(60).nullish(),
  billDate: isoDate, amountPaise: paise, description: z.string().trim().min(3).max(500), billFileKey: z.string().regex(EXPENSE_BILL_KEY, 'Upload the bill photo'),
});

/** expenses.submit — an expense with its bill photo; the approval level is fixed from its amount. */
export async function submitExpense(db: DbOrTx, actor: Actor, input: z.input<typeof submitSchema>) {
  assertCan(actor, 'expenses.submit');
  const v = parseInput(submitSchema, input);
  if (v.billDate > todayIST()) throw new ValidationError('The bill date cannot be in the future.');
  const rules = await getSetting(db, 'expenses.approvals');
  if (!rules) throw new ValidationError('An MD must set who approves expenses up to which amount, in Settings.');
  try {
    return await db.transaction(async (tx) => {
      const [head] = await tx.select().from(ledgerAccounts).where(and(eq(ledgerAccounts.id, v.headAccountId), eq(ledgerAccounts.type, 'EXPENSE'), eq(ledgerAccounts.active, true)));
      if (!head) throw new ValidationError('Choose an expense head.');
      if (v.vendorId) {
        const [ven] = await tx.select().from(vendors).where(eq(vendors.id, v.vendorId));
        if (!ven) throw new NotFoundError('This vendor was not found.');
        if (!ven.verifiedBy) throw new ValidationError('This vendor is not verified yet; another Accounts person verifies it first.');
      }
      const level = expenseApprover(v.amountPaise, rules);
      const [row] = await tx.insert(expenses).values({
        vendorId: v.vendorId ?? null, headAccountId: head.id, branchId: v.branchId, concernId: v.concernId ?? null, billNo: v.billNo || null, billDate: v.billDate,
        amountPaise: v.amountPaise, description: v.description, billFileKey: v.billFileKey, approverLevel: level, submittedBy: actor.staffId,
      }).returning();
      await recordAudit(tx, { actorStaffId: actor.staffId, action: 'expense.submitted', entityType: 'expense', entityId: row!.id, after: { amountPaise: v.amountPaise.toString(), level }, ip: actor.ip });
      return { expenseId: row!.id, approverLevel: level };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('This bill (same vendor, bill number and amount) is already recorded.');
    throw e;
  }
}

async function mayApprove(tx: DbOrTx, actor: Actor, level: ExpenseApprover): Promise<boolean> {
  if (actor.roles.includes('MD')) return true;
  if (level === 'MD') return false;
  if (actor.roles.includes('OH')) return true;
  return level === 'ACCOUNTS_HEAD' && (await isAccountsHead(tx, actor.staffId));
}
const LEVEL_NAME: Record<ExpenseApprover, string> = { ACCOUNTS_HEAD: 'the Accounts Head', OH: 'the OH', MD: 'an MD' };

/** Stage 8 · E: TDS on an expense's payment — by its vendor's section and this financial year's earlier payments to it. */
async function tdsOnExpense(tx: DbOrTx, e: typeof expenses.$inferSelect): Promise<{ paise: bigint; section: string | null }> {
  if (!e.vendorId) return { paise: 0n, section: null };
  const [ven] = await tx.select().from(vendors).where(eq(vendors.id, e.vendorId));
  if (!ven?.tdsSection) return { paise: 0n, section: null };
  const rules = await getSetting(tx, 'tds.payments');
  if (!rules) throw new ValidationError('The CA must set the TDS sections and rates for vendor payments, in Settings.');
  const sec = rules.sections.find((s) => s.code.toUpperCase() === ven.tdsSection);
  if (!sec) throw new ValidationError(`TDS section ${ven.tdsSection} is no longer in the TDS settings; ask the CA.`);
  const fy = financialYearStart(todayIST());
  const [r] = (await tx.execute(sql`SELECT coalesce(sum(amount_paise), 0)::text AS paid FROM expenses WHERE vendor_id = ${ven.id} AND status = 'PAID' AND paid_at >= (${fy}::date)::timestamp AT TIME ZONE 'Asia/Kolkata'`)).rows as { paid: string }[];
  return { paise: tdsForPayment(e.amountPaise, sec, { fyPaidBeforePaise: BigInt(r!.paid), hasPan: !!ven.pan }), section: sec.code };
}

async function lockExpense(tx: DbOrTx, id: string) {
  const [e] = await tx.select().from(expenses).where(eq(expenses.id, id)).for('update');
  if (!e) throw new NotFoundError('This expense was not found.');
  return e;
}

/** expenses.approve — at the expense's level (or higher), never by the person who submitted it. */
export async function approveExpense(db: DbOrTx, actor: Actor, input: { expenseId: string }) {
  assertCan(actor, 'expenses.approve');
  const v = parseInput(z.object({ expenseId: uuid }), input);
  return db.transaction(async (tx) => {
    const e = await lockExpense(tx, v.expenseId);
    if (e.status !== 'SUBMITTED') throw new ConflictError('This expense is not waiting for approval.');
    assertDifferentPeople(e.submittedBy, actor.staffId, 'submitting and approving an expense');
    const level = e.approverLevel as ExpenseApprover;
    if (!(await mayApprove(tx, actor, level))) throw new ValidationError(`An expense of ${formatINR(e.amountPaise)} is approved by ${LEVEL_NAME[level]}.`);
    await tx.update(expenses).set({ status: 'APPROVED', approvedBy: actor.staffId, approvedAt: new Date() }).where(eq(expenses.id, e.id));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'expense.approved', entityType: 'expense', entityId: e.id, after: { level }, ip: actor.ip });
  });
}

/** expenses.approve — refuse a submitted expense with a reason. */
export async function rejectExpense(db: DbOrTx, actor: Actor, input: { expenseId: string; reason: string }) {
  assertCan(actor, 'expenses.approve');
  const v = parseInput(z.object({ expenseId: uuid, reason: z.string().trim().min(3).max(1000) }), input);
  return db.transaction(async (tx) => {
    const e = await lockExpense(tx, v.expenseId);
    if (e.status !== 'SUBMITTED') throw new ConflictError('This expense is not waiting for approval.');
    assertDifferentPeople(e.submittedBy, actor.staffId, 'submitting and refusing an expense');
    if (!(await mayApprove(tx, actor, e.approverLevel as ExpenseApprover))) throw new ValidationError(`This expense is decided by ${LEVEL_NAME[e.approverLevel as ExpenseApprover]}.`);
    await tx.update(expenses).set({ status: 'REJECTED', rejectedBy: actor.staffId, rejectReason: v.reason }).where(eq(expenses.id, e.id));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'expense.rejected', entityType: 'expense', entityId: e.id, after: { reason: v.reason }, ip: actor.ip });
  });
}

/** expenses.pay — Accounts pays an approved expense from MMGC's cash (of its branch), bank or IPM account; posted today. */
export async function payExpense(db: DbOrTx, actor: Actor, input: { expenseId: string; fromAccountId: string; paymentRef?: string | null }) {
  assertCan(actor, 'expenses.pay');
  const v = parseInput(z.object({ expenseId: uuid, fromAccountId: uuid, paymentRef: z.string().trim().max(60).nullish() }), input);
  return db.transaction(async (tx) => {
    const e = await lockExpense(tx, v.expenseId);
    if (e.status !== 'APPROVED') throw new ConflictError('Only an approved expense is paid.');
    assertDifferentPeople(e.submittedBy, actor.staffId, 'submitting and paying an expense');
    const [from] = await tx.select().from(ledgerAccounts).where(and(eq(ledgerAccounts.id, v.fromAccountId), eq(ledgerAccounts.active, true)));
    if (!from || !['CASH', 'BANK', 'IPM'].includes(from.kind)) throw new ValidationError('Pay from a cash, bank or IPM account.');
    if (from.kind === 'CASH' && from.branchId !== e.branchId) throw new ValidationError('Cash is paid from the expense\'s own branch.');
    if (from.kind !== 'CASH' && !v.paymentRef) throw new ValidationError('Enter the bank reference (UTR) of the payment.');
    const [head] = await tx.select({ code: ledgerAccounts.code, name: ledgerAccounts.name }).from(ledgerAccounts).where(eq(ledgerAccounts.id, e.headAccountId));
    const tds = await tdsOnExpense(tx, e);
    const entries = [{ accountCode: head!.code, side: 'DR', amountPaise: e.amountPaise }, { accountCode: from.code, side: 'CR', amountPaise: e.amountPaise - tds.paise }];
    if (tds.paise > 0n) {
      await ensureAccount(tx, { code: 'TDS_PAYABLE_VENDORS', name: 'TDS deducted from vendor payments (owed to the government)', type: 'LIABILITY', kind: 'TDS_PAYABLE' });
      entries.push({ accountCode: 'TDS_PAYABLE_VENDORS', side: 'CR', amountPaise: tds.paise });
    }
    const { transactionId } = await post(tx, actor, {
      kind: 'EXPENSE', businessDate: todayIST(), branchId: e.branchId, source: { type: 'expense', id: e.id }, narration: `${head!.name}: ${e.description}`.slice(0, 200), entries,
    } as never);
    await tx.update(expenses).set({
      status: 'PAID', paidBy: actor.staffId, paidAt: new Date(), paidFromAccountId: from.id, paymentRef: v.paymentRef ?? null, ledgerTransactionId: transactionId, tdsPaise: tds.paise, tdsSection: tds.section,
    }).where(eq(expenses.id, e.id));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'expense.paid', entityType: 'expense', entityId: e.id, after: { from: from.code, transactionId, tdsPaise: tds.paise.toString() }, ip: actor.ip });
    return { transactionId, tdsPaise: tds.paise, paidPaise: e.amountPaise - tds.paise };
  });
}

export interface ExpenseRow {
  id: string; status: string; approver_level: ExpenseApprover; amount: string; description: string; bill_no: string | null; bill_date: string; head: string;
  branch: string; vendor: string | null; submitted_by: string; submitter: string; approver: string | null; reject_reason: string | null; branch_id: string; created_at: string;
}

/** expenses.view — expenses, newest first (optionally one status). */
export async function listExpenses(db: DbOrTx, actor: Actor, status?: string): Promise<ExpenseRow[]> {
  assertCan(actor, 'expenses.view');
  return (await db.execute(sql`SELECT e.id, e.status, e.approver_level, e.amount_paise::text AS amount, e.description, e.bill_no, e.bill_date::text, a.name AS head,
      b.name AS branch, v.name AS vendor, e.submitted_by, s.name AS submitter, ap.name AS approver, e.reject_reason, e.branch_id, e.created_at
    FROM expenses e JOIN ledger_accounts a ON a.id = e.head_account_id JOIN branches b ON b.id = e.branch_id LEFT JOIN vendors v ON v.id = e.vendor_id
    JOIN staff s ON s.id = e.submitted_by LEFT JOIN staff ap ON ap.id = e.approved_by
    WHERE ${status ? sql`e.status = ${status}` : sql`true`} ORDER BY e.created_at DESC LIMIT 200`)).rows as unknown as ExpenseRow[];
}

/** expenses.view — the bill file of an expense. */
export async function locateExpenseBill(db: DbOrTx, actor: Actor, expenseId: string): Promise<{ s3Key: string; mime: string; fileName: string }> {
  assertCan(actor, 'expenses.view');
  const [e] = await db.select({ key: expenses.billFileKey }).from(expenses).where(eq(expenses.id, expenseId));
  if (!e) throw new NotFoundError('This expense was not found.');
  const ext = e.key.split('.').pop()!;
  const mime = ({ jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' } as Record<string, string>)[ext]!;
  return { s3Key: e.key, mime, fileName: `bill.${ext}` };
}

export async function listVendors(db: DbOrTx, actor: Actor) {
  assertCan(actor, 'expenses.view');
  return (await db.execute(sql`SELECT v.id, v.name, v.pan, v.gstin, v.phone, v.added_by, a.name AS adder, w.name AS verifier FROM vendors v
    JOIN staff a ON a.id = v.added_by LEFT JOIN staff w ON w.id = v.verified_by ORDER BY v.name`)).rows as {
    id: string; name: string; pan: string | null; gstin: string | null; phone: string | null; added_by: string; adder: string; verifier: string | null;
  }[];
}

/** Cash (with its branch), bank and IPM accounts an expense can be paid from. */
export async function moneyAccounts(db: DbOrTx): Promise<{ id: string; name: string; kind: string; branch_id: string | null }[]> {
  return (await db.execute(sql`SELECT id, name, kind::text AS kind, branch_id FROM ledger_accounts WHERE active AND kind::text IN ('CASH', 'BANK', 'IPM') ORDER BY kind, name`)).rows as never;
}

export interface TdsRow { id: string; paid_at: string; vendor: string; pan: string | null; section: string; amount: string; tds: string; quarter: string }

/** tds.view — TDS deducted from vendor payments, newest first, with the financial-year quarter (Q1 = Apr–Jun). */
export async function tdsRegister(db: DbOrTx, actor: Actor): Promise<TdsRow[]> {
  assertCan(actor, 'tds.view');
  return (await db.execute(sql`SELECT e.id, (e.paid_at AT TIME ZONE 'Asia/Kolkata')::date::text AS paid_at, v.name AS vendor, v.pan, e.tds_section AS section,
      e.amount_paise::text AS amount, e.tds_paise::text AS tds,
      'Q' || (((extract(month FROM e.paid_at AT TIME ZONE 'Asia/Kolkata')::int + 8) % 12) / 3 + 1)::text AS quarter
    FROM expenses e JOIN vendors v ON v.id = e.vendor_id WHERE e.status = 'PAID' AND e.tds_paise > 0 ORDER BY e.paid_at DESC LIMIT 500`)).rows as unknown as TdsRow[];
}
