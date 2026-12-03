// Owner: 3a track D (Payout + booking + ledger). Replace the bodies, keep the signatures.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  actionItems, alias, and, asc, branches, concerns, count, customers, desc, eq, gte, inArray, isNull, ledgerAccountBalances, ledgerAccounts,
  ledgerEntries, ledgerTransactions, loanEvents, loans, lte, or, sql, staff, isUniqueViolation, type DbOrTx,
} from '@mmgc/db';
import {
  ACCOUNT_CODE_PATTERN, LEDGER_TXN_KINDS, LoanEventError, accountCode, formatINR, isAllowedAccountType, isBalanced, isIsoDate, isServicingPosting, openingBalanceOf,
  todayIST,
  type AccountKind, type AccountType, type LedgerSide, type LedgerTxnKind, type LedgerTransactionDraft, type LoanType,
} from '@mmgc/domain';
import {
  ConflictError, ForbiddenError, NotFoundError, ValidationError, assertCan, assertDifferentPeople, branchScope, can,
  completeActionItemsByDedupeKey, createActionItem, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { postOpeningBalance } from './posting-rules';
import type { AccountBalance, AccountRow, AccountSpec, LedgerEntryQuery, LedgerEntryRow, PostedTransaction } from './types';

const MAX_LINES = 100;

function validateDraft(draft: LedgerTransactionDraft): void {
  if (!(LEDGER_TXN_KINDS as readonly string[]).includes(draft.kind)) throw new ValidationError(`Unknown posting kind ${String(draft.kind)}.`);
  if (draft.kind === 'REVERSAL' || draft.reversesId) throw new ValidationError('Use a reversal to correct a posting; it cannot be posted directly.');
  if (!isIsoDate(draft.businessDate)) throw new ValidationError('A posting needs a business date (YYYY-MM-DD).');
  if (!draft.narration?.trim() || draft.narration.length > 500) throw new ValidationError('A posting needs a short narration (up to 500 characters).');
  if (!draft.branchId) throw new ValidationError('A posting needs a branch.');
  if (draft.entries.length > MAX_LINES) throw new ValidationError(`A posting can have at most ${MAX_LINES} lines.`);
  for (const e of draft.entries) {
    if (!ACCOUNT_CODE_PATTERN.test(e.accountCode)) throw new ValidationError(`"${e.accountCode}" is not an account code.`);
    if (e.side !== 'DR' && e.side !== 'CR') throw new ValidationError('Every line is a debit (DR) or a credit (CR).');
  }
  if (!isBalanced(draft.entries)) {
    const sum = (side: LedgerSide) => draft.entries.filter((e) => e.side === side).reduce((a, e) => a + e.amountPaise, 0n);
    throw new ValidationError(
      `This posting is not balanced (debits ${formatINR(sum('DR'))}, credits ${formatINR(sum('CR'))}, ${draft.entries.length} lines). ` +
        'It needs at least two lines, every amount above zero, and debits equal to credits.',
    );
  }
}

/** Inserts the transaction and its lines (accounts resolved by code). Must run inside a database transaction. */
async function insertPosting(
  tx: DbOrTx,
  postedBy: string | null,
  draft: LedgerTransactionDraft,
  opts: { allowInactive?: boolean } = {},
): Promise<PostedTransaction> {
  const codes = [...new Set(draft.entries.map((e) => e.accountCode))];
  const accounts = await tx
    .select({ id: ledgerAccounts.id, code: ledgerAccounts.code, active: ledgerAccounts.active })
    .from(ledgerAccounts)
    .where(inArray(ledgerAccounts.code, codes));
  const byCode = new Map(accounts.map((a) => [a.code, a]));
  for (const code of codes) {
    const a = byCode.get(code);
    if (!a) throw new NotFoundError(`There is no ledger account ${code}. Ask Accounts to set it up, then try again.`);
    if (!a.active && !opts.allowInactive) throw new NotFoundError(`Ledger account ${code} is closed. Use an open account.`);
  }
  const [t] = await tx
    .insert(ledgerTransactions)
    .values({
      kind: draft.kind,
      businessDate: draft.businessDate,
      narration: draft.narration.trim(),
      branchId: draft.branchId,
      concernId: draft.concernId ?? null,
      loanId: draft.loanId ?? null,
      sourceType: draft.source?.type ?? null,
      sourceId: draft.source?.id ?? null,
      reversesId: draft.reversesId ?? null,
      reason: draft.reason?.trim() || null,
      takeoverId: draft.takeoverId ?? null,
      postedBy,
    })
    .returning({ id: ledgerTransactions.id, txnNo: ledgerTransactions.txnNo });
  await tx.insert(ledgerEntries).values(
    draft.entries.map((e, i) => ({
      transactionId: t!.id,
      lineNo: i + 1,
      accountId: byCode.get(e.accountCode)!.id,
      side: e.side,
      amountPaise: e.amountPaise,
      loanId: e.loanId ?? null,
      memo: e.memo?.trim() || null,
    })),
  );
  return { transactionId: t!.id, txnNo: t!.txnNo };
}

/**
 * Posts one transaction: checks isBalanced (ValidationError otherwise — the DB's deferred trigger is the backstop),
 * resolves account codes to active ledger_accounts (NotFound for unknown codes), inserts the transaction and its lines.
 * actor null = the system. Call inside the business transaction (payout check + booking) so all of it commits together.
 * Runs in its own savepoint when given a transaction (a real transaction when given the pool), so a failure leaves
 * no partial posting behind. Callers check permissions (posting rules are not user actions).
 */
export async function post(db: DbOrTx, actor: Actor | null, draft: LedgerTransactionDraft): Promise<PostedTransaction> {
  validateDraft(draft);
  return db.transaction((tx) => insertPosting(tx, actor?.staffId ?? null, draft));
}

const reverseSchema = z.object({
  transactionId: z.uuid('Pick a posting'),
  reason: z.string().trim().min(3, 'Say why it is reversed (at least 3 characters)').max(500),
  businessDate: z.string().refine(isIsoDate, 'Pick a date'),
});

/**
 * A REVERSAL of `transactionId` (every line mirrored), with a reason. One reversal per transaction (DB unique).
 * A reversal is never itself reversed (post the correct entry instead). Callers check permissions
 * (decideReversal: MD, a different person from the requester).
 */
export async function reverse(
  db: DbOrTx,
  actor: Actor,
  input: { transactionId: string; reason: string; businessDate: string },
): Promise<PostedTransaction> {
  const v = parseInput(reverseSchema, input);
  return db.transaction(async (tx) => {
    // Serialise reversals of one posting with a transaction-level advisory lock: a row lock (FOR SHARE) needs UPDATE
    // privilege, which the app user does not have on the append-only ledger (I4). The UNIQUE reverses_id is the backstop.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`ledger.reverse:${v.transactionId}`}, 0))`);
    const [orig] = await tx.select().from(ledgerTransactions).where(eq(ledgerTransactions.id, v.transactionId));
    if (!orig) throw new NotFoundError('This posting was not found.');
    if (orig.kind === 'REVERSAL') throw new ValidationError('A reversal cannot be reversed. Post the correct entry instead.');
    if (v.businessDate < orig.businessDate) throw new ValidationError(`A reversal cannot be dated before the posting it reverses (${orig.businessDate}).`);
    const [already] = await tx.select({ id: ledgerTransactions.id }).from(ledgerTransactions).where(eq(ledgerTransactions.reversesId, orig.id));
    if (already) throw new ConflictError(`Posting ${orig.txnNo} has already been reversed.`);
    const lines = await tx
      .select({ code: ledgerAccounts.code, side: ledgerEntries.side, amountPaise: ledgerEntries.amountPaise, loanId: ledgerEntries.loanId, memo: ledgerEntries.memo })
      .from(ledgerEntries)
      .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId))
      .where(eq(ledgerEntries.transactionId, orig.id))
      .orderBy(asc(ledgerEntries.lineNo));
    const draft: LedgerTransactionDraft = {
      kind: 'REVERSAL',
      businessDate: v.businessDate,
      narration: `Reversal of posting ${orig.txnNo}`,
      branchId: orig.branchId,
      concernId: orig.concernId,
      loanId: orig.loanId,
      source: { type: 'ledger_transaction', id: orig.id },
      reversesId: orig.id,
      reason: v.reason,
      entries: lines.map((l) => ({ accountCode: l.code, side: l.side === 'DR' ? 'CR' : 'DR', amountPaise: l.amountPaise, loanId: l.loanId, memo: l.memo })),
    };
    if (!isBalanced(draft.entries)) throw new Error(`ledger: posting ${orig.txnNo} is not balanced`);
    try {
      return await tx.transaction((sp) => insertPosting(sp, actor.staffId, draft, { allowInactive: true }));
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictError(`Posting ${orig.txnNo} has already been reversed.`);
      throw e;
    }
  });
}

/** Get-or-create an account by code (idempotent; a different type/kind for an existing code is a ConflictError). */
export async function ensureAccount(db: DbOrTx, spec: AccountSpec): Promise<{ id: string }> {
  if (!ACCOUNT_CODE_PATTERN.test(spec.code)) throw new ValidationError(`"${spec.code}" is not an account code.`);
  if (!isAllowedAccountType(spec.kind, spec.type)) throw new ValidationError(`A ${spec.kind} account cannot be of type ${spec.type}.`);
  if (!spec.name?.trim()) throw new ValidationError('An account needs a name.');
  const find = async () => (await db.select().from(ledgerAccounts).where(eq(ledgerAccounts.code, spec.code)))[0];
  let row = await find();
  if (!row) {
    await db
      .insert(ledgerAccounts)
      .values({
        code: spec.code, name: spec.name.trim(), type: spec.type, kind: spec.kind, concernId: spec.concernId ?? null, branchId: spec.branchId ?? null,
        loanType: spec.loanType ?? null, bankName: spec.bankName ?? null, bankAccountLast4: spec.bankAccountLast4 ?? null,
      })
      .onConflictDoNothing({ target: ledgerAccounts.code });
    row = await find();
  }
  if (!row) throw new Error(`ledger: account ${spec.code} could not be created`);
  const same = row.type === spec.type && row.kind === spec.kind && (row.concernId ?? null) === (spec.concernId ?? null)
    && (row.branchId ?? null) === (spec.branchId ?? null) && (row.loanType ?? null) === (spec.loanType ?? null);
  if (!same) throw new ConflictError(`Ledger account ${spec.code} already exists with a different type, kind or dimensions.`);
  return { id: row.id };
}

const accountCols = {
  id: ledgerAccounts.id, code: ledgerAccounts.code, name: ledgerAccounts.name, type: ledgerAccounts.type, kind: ledgerAccounts.kind,
  concernId: ledgerAccounts.concernId, branchId: ledgerAccounts.branchId, loanType: ledgerAccounts.loanType, active: ledgerAccounts.active,
};

/** Accounts the actor may see: all-branch roles see all; others their branch's and the branch-less ones. */
function accountScope(actor: Actor) {
  const scope = branchScope(actor, 'ledger.view');
  return scope === null ? undefined : or(isNull(ledgerAccounts.branchId), eq(ledgerAccounts.branchId, scope));
}

/** ledger.view */
export async function listAccounts(db: DbOrTx, actor: Actor): Promise<AccountRow[]> {
  assertCan(actor, 'ledger.view');
  return db.select(accountCols).from(ledgerAccounts).where(accountScope(actor)).orderBy(asc(ledgerAccounts.code));
}

/** ASSET/EXPENSE = debit − credit; LIABILITY/EQUITY/INCOME = credit − debit. */
export const signedBalance = (type: AccountType, debitPaise: bigint, creditPaise: bigint): bigint =>
  type === 'ASSET' || type === 'EXPENSE' ? debitPaise - creditPaise : creditPaise - debitPaise;

/** Derived from ledger_account_balances (ledger.view). */
export async function accountBalance(db: DbOrTx, actor: Actor, accountId: string): Promise<AccountBalance> {
  assertCan(actor, 'ledger.view');
  if (!z.uuid().safeParse(accountId).success) throw new NotFoundError('This account was not found.');
  const [r] = await db
    .select({ type: ledgerAccounts.type, debitPaise: ledgerAccountBalances.debitPaise, creditPaise: ledgerAccountBalances.creditPaise })
    .from(ledgerAccounts)
    .innerJoin(ledgerAccountBalances, eq(ledgerAccountBalances.accountId, ledgerAccounts.id))
    .where(and(eq(ledgerAccounts.id, accountId), accountScope(actor)));
  if (!r) throw new NotFoundError('This account was not found.');
  const debitPaise = BigInt(r.debitPaise);
  const creditPaise = BigInt(r.creditPaise);
  return { accountId, debitPaise, creditPaise, balancePaise: signedBalance(r.type, debitPaise, creditPaise) };
}

/** Every visible account with its derived balance (the chart on /accounts/ledger). ledger.view. */
export interface AccountWithBalance extends AccountRow {
  debitPaise: bigint;
  creditPaise: bigint;
  balancePaise: bigint;
}

export async function listAccountBalances(db: DbOrTx, actor: Actor): Promise<AccountWithBalance[]> {
  assertCan(actor, 'ledger.view');
  const rows = await db
    .select({ ...accountCols, debitPaise: ledgerAccountBalances.debitPaise, creditPaise: ledgerAccountBalances.creditPaise })
    .from(ledgerAccounts)
    .innerJoin(ledgerAccountBalances, eq(ledgerAccountBalances.accountId, ledgerAccounts.id))
    .where(accountScope(actor))
    .orderBy(asc(ledgerAccounts.code));
  return rows.map((r) => {
    const debitPaise = BigInt(r.debitPaise);
    const creditPaise = BigInt(r.creditPaise);
    return { ...r, debitPaise, creditPaise, balancePaise: signedBalance(r.type, debitPaise, creditPaise) };
  });
}

/** Σ debits and Σ credits over the whole ledger; always equal (double entry). ledger.view. */
export async function trialBalance(db: DbOrTx, actor: Actor): Promise<{ debitPaise: bigint; creditPaise: bigint }> {
  assertCan(actor, 'ledger.view');
  const [r] = await db
    .select({
      debitPaise: sql<string>`COALESCE(SUM(${ledgerEntries.amountPaise}) FILTER (WHERE ${ledgerEntries.side} = 'DR'), 0)::text`,
      creditPaise: sql<string>`COALESCE(SUM(${ledgerEntries.amountPaise}) FILTER (WHERE ${ledgerEntries.side} = 'CR'), 0)::text`,
    })
    .from(ledgerEntries);
  return { debitPaise: BigInt(r!.debitPaise), creditPaise: BigInt(r!.creditPaise) };
}

const reversal = alias(ledgerTransactions, 'reversal');

/** Lines, newest first, paged (ledger.view). */
export async function listEntries(db: DbOrTx, actor: Actor, query: LedgerEntryQuery): Promise<{ rows: LedgerEntryRow[]; total: number }> {
  assertCan(actor, 'ledger.view');
  const pageSize = Math.min(Math.max(Math.trunc(query.pageSize ?? 50), 1), 200);
  const page = Math.max(Math.trunc(query.page ?? 1), 1);
  const uuid = z.uuid();
  if (query.accountId && !uuid.safeParse(query.accountId).success) return { rows: [], total: 0 };
  if (query.loanId && !uuid.safeParse(query.loanId).success) return { rows: [], total: 0 };
  if ((query.from && !isIsoDate(query.from)) || (query.to && !isIsoDate(query.to))) throw new ValidationError('Dates are YYYY-MM-DD.');
  const where = and(
    query.accountId ? eq(ledgerEntries.accountId, query.accountId) : undefined,
    query.loanId ? eq(ledgerEntries.loanId, query.loanId) : undefined,
    query.from ? gte(ledgerTransactions.businessDate, query.from) : undefined,
    query.to ? lte(ledgerTransactions.businessDate, query.to) : undefined,
    // Same scope as listTransactions / getTransaction: by the posting's branch.
    branchScope(actor, 'ledger.view') === null ? undefined : eq(ledgerTransactions.branchId, branchScope(actor, 'ledger.view')!),
  );
  const base = db
    .select({
      transactionId: ledgerTransactions.id, txnNo: ledgerTransactions.txnNo, businessDate: ledgerTransactions.businessDate, kind: ledgerTransactions.kind,
      narration: ledgerTransactions.narration, lineNo: ledgerEntries.lineNo, accountId: ledgerEntries.accountId, accountCode: ledgerAccounts.code,
      side: ledgerEntries.side, amountPaise: ledgerEntries.amountPaise, loanId: ledgerEntries.loanId, reversesId: ledgerTransactions.reversesId,
      postedAt: ledgerTransactions.postedAt,
    })
    .from(ledgerEntries)
    .innerJoin(ledgerTransactions, eq(ledgerTransactions.id, ledgerEntries.transactionId))
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId))
    .where(where);
  const [rows, [c]] = await Promise.all([
    base.orderBy(desc(ledgerTransactions.txnNo), asc(ledgerEntries.lineNo)).limit(pageSize).offset((page - 1) * pageSize),
    db
      .select({ n: count() })
      .from(ledgerEntries)
      .innerJoin(ledgerTransactions, eq(ledgerTransactions.id, ledgerEntries.transactionId))
      .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId))
      .where(where),
  ]);
  return { rows, total: Number(c?.n ?? 0) };
}

export interface LedgerTransactionDetail {
  id: string;
  txnNo: number;
  kind: LedgerTxnKind;
  businessDate: string;
  narration: string;
  branchId: string;
  concernId: string | null;
  loanId: string | null;
  loanSubHead: string | null;
  sourceType: string | null;
  sourceId: string | null;
  reversesId: string | null;
  reversesTxnNo: number | null;
  /** The reversal that undid this posting, if any. */
  reversedBy: { id: string; txnNo: number } | null;
  reason: string | null;
  postedBy: string | null;
  postedByName: string | null;
  postedAt: Date;
  lines: {
    lineNo: number;
    accountId: string;
    accountCode: string;
    accountName: string;
    side: LedgerSide;
    amountPaise: bigint;
    loanId: string | null;
    memo: string | null;
  }[];
  /** An open reversal request (requestReversal), if any. */
  reversalRequest: ReversalRequestRow | null;
}

const original = alias(ledgerTransactions, 'original');

/** One posting with its lines (drill-down; ledger.view). */
export async function getTransaction(db: DbOrTx, actor: Actor, transactionId: string): Promise<LedgerTransactionDetail> {
  assertCan(actor, 'ledger.view');
  if (!z.uuid().safeParse(transactionId).success) throw new NotFoundError('This posting was not found.');
  const [t] = await db
    .select({
      id: ledgerTransactions.id, txnNo: ledgerTransactions.txnNo, kind: ledgerTransactions.kind, businessDate: ledgerTransactions.businessDate,
      narration: ledgerTransactions.narration, branchId: ledgerTransactions.branchId, concernId: ledgerTransactions.concernId,
      loanId: ledgerTransactions.loanId, loanSubHead: loans.subHead, sourceType: ledgerTransactions.sourceType, sourceId: ledgerTransactions.sourceId,
      reversesId: ledgerTransactions.reversesId, reversesTxnNo: original.txnNo, reversalId: reversal.id, reversalTxnNo: reversal.txnNo,
      reason: ledgerTransactions.reason, postedBy: ledgerTransactions.postedBy, postedByName: staff.name, postedAt: ledgerTransactions.postedAt,
    })
    .from(ledgerTransactions)
    .leftJoin(original, eq(original.id, ledgerTransactions.reversesId))
    .leftJoin(reversal, eq(reversal.reversesId, ledgerTransactions.id))
    .leftJoin(loans, eq(loans.id, ledgerTransactions.loanId))
    .leftJoin(staff, eq(staff.id, ledgerTransactions.postedBy))
    .where(eq(ledgerTransactions.id, transactionId));
  if (!t) throw new NotFoundError('This posting was not found.');
  const scope = branchScope(actor, 'ledger.view');
  if (scope !== null && t.branchId !== scope) throw new NotFoundError('This posting was not found.');
  const lines = await db
    .select({
      lineNo: ledgerEntries.lineNo, accountId: ledgerEntries.accountId, accountCode: ledgerAccounts.code, accountName: ledgerAccounts.name,
      side: ledgerEntries.side, amountPaise: ledgerEntries.amountPaise, loanId: ledgerEntries.loanId, memo: ledgerEntries.memo,
    })
    .from(ledgerEntries)
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId))
    .where(eq(ledgerEntries.transactionId, transactionId))
    .orderBy(asc(ledgerEntries.lineNo));
  const requests = await openReversalRequests(db, transactionId);
  const { reversalId, reversalTxnNo, ...rest } = t;
  return {
    ...rest,
    reversedBy: reversalId && reversalTxnNo != null ? { id: reversalId, txnNo: reversalTxnNo } : null,
    lines,
    reversalRequest: requests[0] ?? null,
  };
}

/** Recent postings (headers only, newest first) for the ledger page. ledger.view. */
export interface LedgerTransactionRow {
  id: string;
  txnNo: number;
  kind: LedgerTxnKind;
  businessDate: string;
  narration: string;
  amountPaise: bigint;
  loanId: string | null;
  /** The loan's sub-head (for the narration shown in the user's language). */
  loanSubHead: string | null;
  reversesId: string | null;
  reversesTxnNo: number | null;
  reversed: boolean;
  postedAt: Date;
}

export async function listTransactions(
  db: DbOrTx,
  actor: Actor,
  query: { page?: number; pageSize?: number; accountId?: string } = {},
): Promise<{ rows: LedgerTransactionRow[]; total: number }> {
  assertCan(actor, 'ledger.view');
  const pageSize = Math.min(Math.max(Math.trunc(query.pageSize ?? 25), 1), 100);
  const page = Math.max(Math.trunc(query.page ?? 1), 1);
  if (query.accountId && !z.uuid().safeParse(query.accountId).success) return { rows: [], total: 0 };
  const scope = branchScope(actor, 'ledger.view');
  const where = and(
    scope === null ? undefined : eq(ledgerTransactions.branchId, scope),
    query.accountId
      ? sql`EXISTS (SELECT 1 FROM ledger_entries e WHERE e.transaction_id = "ledger_transactions"."id" AND e.account_id = ${query.accountId})`
      : undefined,
  );
  const [rows, [c]] = await Promise.all([
    db
      .select({
        id: ledgerTransactions.id, txnNo: ledgerTransactions.txnNo, kind: ledgerTransactions.kind, businessDate: ledgerTransactions.businessDate,
        narration: ledgerTransactions.narration, loanId: ledgerTransactions.loanId, reversesId: ledgerTransactions.reversesId,
        postedAt: ledgerTransactions.postedAt, loanSubHead: loans.subHead, reversesTxnNo: original.txnNo,
        amountPaise: sql<string>`(SELECT SUM(e.amount_paise) FROM ledger_entries e WHERE e.transaction_id = "ledger_transactions"."id" AND e.side = 'DR')::text`,
        reversed: sql<boolean>`EXISTS (SELECT 1 FROM ledger_transactions r WHERE r.reverses_id = "ledger_transactions"."id")`,
      })
      .from(ledgerTransactions)
      .leftJoin(loans, eq(loans.id, ledgerTransactions.loanId))
      .leftJoin(original, eq(original.id, ledgerTransactions.reversesId))
      .where(where)
      .orderBy(desc(ledgerTransactions.txnNo))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db.select({ n: count() }).from(ledgerTransactions).where(where),
  ]);
  return { rows: rows.map((r) => ({ ...r, amountPaise: BigInt(r.amountPaise ?? '0') })), total: Number(c?.n ?? 0) };
}

// ---------- Reversal requests (two people: one asks with a reason, an MD approves) ----------

export const REVERSAL_ACTION_KIND = 'ledger.reversalRequested';
const reversalKey = (transactionId: string) => `ledger.reversal:${transactionId}`;

export interface ReversalRequestRow {
  actionItemId: string;
  transactionId: string;
  txnNo: number;
  reason: string;
  requestedById: string;
  requestedByName: string | null;
  requestedAt: Date;
}

async function openReversalRequests(db: DbOrTx, transactionId?: string): Promise<ReversalRequestRow[]> {
  const rows = await db
    .select({ id: actionItems.id, entityId: actionItems.entityId, params: actionItems.params, createdAt: actionItems.createdAt })
    .from(actionItems)
    .where(and(
      eq(actionItems.kind, REVERSAL_ACTION_KIND), isNull(actionItems.doneAt),
      transactionId ? eq(actionItems.entityId, transactionId) : undefined,
    ))
    .orderBy(asc(actionItems.createdAt));
  const ids = [...new Set(rows.map((r) => String((r.params as Record<string, unknown>).requestedById ?? '')).filter(Boolean))];
  const names = ids.length ? await db.select({ id: staff.id, name: staff.name }).from(staff).where(inArray(staff.id, ids)) : [];
  return rows.map((r) => {
    const p = r.params as Record<string, unknown>;
    return {
      actionItemId: r.id,
      transactionId: r.entityId ?? '',
      txnNo: Number(p.txnNo),
      reason: String(p.reason ?? ''),
      requestedById: String(p.requestedById ?? ''),
      requestedByName: names.find((n) => n.id === p.requestedById)?.name ?? null,
      requestedAt: r.createdAt,
    };
  });
}

/** Open reversal requests (ledger.view). */
export async function listReversalRequests(db: DbOrTx, actor: Actor): Promise<ReversalRequestRow[]> {
  assertCan(actor, 'ledger.view');
  return openReversalRequests(db);
}

/** Who approves a reversal: an MD (the MD approval permission), never the person who asked for it. */
export const canDecideReversal = (actor: Actor) => can(actor, 'ledger.reverse.approve');

const requestReversalSchema = z.object({
  transactionId: z.uuid('Pick a posting'),
  reason: z.string().trim().min(3, 'Say why it should be reversed (at least 3 characters)').max(500, 'At most 500 characters'),
});

/**
 * ledger.reverse.request (D-2: Accounts): asks for a posting to be reversed, with a reason. Raises a My-actions item for the MD (one open request
 * per posting); audit 'ledger.reversal_requested'. Refused for a reversal, an already reversed posting, and a loan
 * payout's disbursal (the loan would stay booked — it is corrected through the loan, not the ledger alone).
 */
export async function requestReversal(db: DbOrTx, actor: Actor, input: unknown): Promise<{ actionItemId: string }> {
  assertCan(actor, 'ledger.reverse.request');
  const v = parseInput(requestReversalSchema, input);
  return db.transaction(async (tx) => {
    const [t] = await tx.select().from(ledgerTransactions).where(eq(ledgerTransactions.id, v.transactionId));
    if (!t) throw new NotFoundError('This posting was not found.');
    const scope = branchScope(actor, 'ledger.view');
    if (scope !== null && t.branchId !== scope) throw new NotFoundError('This posting was not found.');
    if (t.kind === 'REVERSAL') throw new ValidationError('A reversal cannot be reversed. Post the correct entry instead.');
    if (t.sourceType === 'payout') {
      throw new ValidationError('A loan payout cannot be reversed here: the loan would stay booked. Ask an MD to correct the loan.');
    }
    // Stage 3b (review I7): reversing a payment, interest recognition, closure, purchase … here would break "ledger
    // interest = engine interest" (3a M-7) — those are reversed through the servicing reversal, which re-derives the loan.
    if (isServicingPosting(t.kind, t.sourceType)) {
      throw new ValidationError('This posting belongs to a loan servicing event. Ask for a servicing reversal (for a payment: request a payment reversal) instead.');
    }
    const [done] = await tx.select({ id: ledgerTransactions.id }).from(ledgerTransactions).where(eq(ledgerTransactions.reversesId, t.id));
    if (done) throw new ConflictError(`Posting ${t.txnNo} has already been reversed.`);
    const item = await createActionItem(tx, {
      kind: REVERSAL_ACTION_KIND, assigneeRole: 'MD', entityType: 'ledger_transaction', entityId: t.id,
      href: `/accounts/ledger?open=${t.id}`, params: { txnNo: t.txnNo, reason: v.reason, requestedById: actor.staffId },
      dedupeKey: reversalKey(t.id),
    });
    if (!item) throw new ConflictError(`A reversal of posting ${t.txnNo} has already been asked for. Wait for the MD's decision.`);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'ledger.reversal_requested', entityType: 'ledger_transaction', entityId: t.id,
      after: { txnNo: t.txnNo }, reason: v.reason, ip: actor.ip,
    });
    return { actionItemId: item.id };
  });
}

const decideReversalSchema = z.object({
  transactionId: z.uuid('Pick a posting'),
  decision: z.enum(['APPROVE', 'REJECT']),
  note: z.string().trim().max(500).optional(),
});

/**
 * ledger.reverse.approve (D-2: MD), a different person from the requester: APPROVE posts the reversal (business date today,
 * the requester's reason) and closes the request; REJECT closes it. Audit 'ledger.reversed' / 'ledger.reversal_rejected'.
 */
export async function decideReversal(
  db: DbOrTx,
  actor: Actor,
  input: unknown,
  today: string = todayIST(),
): Promise<{ reversal: PostedTransaction | null }> {
  if (!canDecideReversal(actor)) throw new ForbiddenError('Only an MD can approve a reversal.');
  const v = parseInput(decideReversalSchema, input);
  return db.transaction(async (tx) => {
    const [item] = await tx
      .select({ id: actionItems.id, params: actionItems.params })
      .from(actionItems)
      .where(and(eq(actionItems.dedupeKey, reversalKey(v.transactionId)), isNull(actionItems.doneAt)))
      .for('update');
    if (!item) throw new NotFoundError('There is no open reversal request for this posting. It may have been decided already.');
    const p = item.params as Record<string, unknown>;
    assertDifferentPeople(String(p.requestedById ?? ''), actor.staffId, 'ask for and approve the same reversal');
    let posted: PostedTransaction | null = null;
    if (v.decision === 'APPROVE') {
      posted = await reverse(tx, actor, { transactionId: v.transactionId, reason: String(p.reason ?? ''), businessDate: today });
    }
    await completeActionItemsByDedupeKey(tx, reversalKey(v.transactionId), actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: v.decision === 'APPROVE' ? 'ledger.reversed' : 'ledger.reversal_rejected',
      entityType: 'ledger_transaction', entityId: v.transactionId,
      after: posted ? { reversalId: posted.transactionId, reversalTxnNo: posted.txnNo } : null,
      reason: v.note || (v.decision === 'APPROVE' ? String(p.reason ?? '') : null), ip: actor.ip,
    });
    return { reversal: posted };
  });
}

// ---------- Chart set-up ----------

/** The branch's cash account CASH:<branchCode> (get-or-create). */
export async function ensureBranchCashAccount(db: DbOrTx, branchId: string): Promise<{ id: string; code: string }> {
  const [b] = await db.select({ code: branches.code, name: branches.name }).from(branches).where(eq(branches.id, branchId));
  if (!b) throw new NotFoundError('This branch was not found.');
  const code = accountCode.cash(b.code);
  const { id } = await ensureAccount(db, { code, name: `Cash — ${b.name}`, type: 'ASSET', kind: 'CASH', branchId });
  return { id, code };
}

/** Loan principal + interest receivable for a concern and loan type, and the concern's opening equity (get-or-create). */
export async function ensureLoanAccounts(
  db: DbOrTx,
  c: { concernId: string; concernCode: string; loanType: LoanType },
): Promise<void> {
  const type = c.loanType.toLowerCase();
  await ensureAccount(db, {
    code: accountCode.loanPrincipal(c.concernCode, c.loanType), name: `${c.concernCode} ${type} loans — principal`, type: 'ASSET',
    kind: 'LOAN_PRINCIPAL', concernId: c.concernId, loanType: c.loanType,
  });
  await ensureAccount(db, {
    code: accountCode.interestReceivable(c.concernCode, c.loanType), name: `${c.concernCode} ${type} loans — interest receivable`,
    type: 'ASSET', kind: 'INTEREST_RECEIVABLE', concernId: c.concernId, loanType: c.loanType,
  });
}

/**
 * Stage 3b: the servicing accounts of a concern and loan type (get-or-create; called by the 3b postings before they
 * post): interest income, penal receivable + penal income (penal is a receivable, not interest — plan §2), and for EMI
 * loans fee receivable + fee income (late / bounce / foreclosure charges).
 */
export async function ensureServicingAccounts(
  db: DbOrTx,
  c: { concernId: string; concernCode: string; loanType: LoanType },
): Promise<void> {
  const type = c.loanType.toLowerCase();
  const dims = { concernId: c.concernId, loanType: c.loanType };
  await ensureLoanAccounts(db, c);
  await ensureAccount(db, { code: accountCode.interestIncome(c.concernCode, c.loanType), name: `${c.concernCode} ${type} loans — interest income`, type: 'INCOME', kind: 'INTEREST_INCOME', ...dims });
  await ensureAccount(db, { code: accountCode.penalReceivable(c.concernCode, c.loanType), name: `${c.concernCode} ${type} loans — penal receivable`, type: 'ASSET', kind: 'PENAL_RECEIVABLE', ...dims });
  await ensureAccount(db, { code: accountCode.penalIncome(c.concernCode, c.loanType), name: `${c.concernCode} ${type} loans — penal income`, type: 'INCOME', kind: 'PENAL_INCOME', ...dims });
  await ensureAccount(db, { code: accountCode.interestWaived(c.concernCode, c.loanType), name: `${c.concernCode} ${type} loans — interest and penal waived`, type: 'INCOME', kind: 'INTEREST_WAIVED', ...dims });
  if (c.loanType !== 'GOLD') {
    await ensureAccount(db, { code: accountCode.feeReceivable(c.concernCode, c.loanType), name: `${c.concernCode} ${type} loans — fees receivable`, type: 'ASSET', kind: 'FEE_RECEIVABLE', ...dims });
    await ensureAccount(db, { code: accountCode.feeIncome(c.concernCode, c.loanType), name: `${c.concernCode} ${type} loans — fee income`, type: 'INCOME', kind: 'FEE_INCOME', ...dims });
  }
}

/** Stage 3b: money owed back to customers of a concern (customer credit, A). */
export async function ensureCustomerPayableAccount(db: DbOrTx, c: { concernId: string; concernCode: string }): Promise<{ id: string; code: string }> {
  const code = accountCode.customerPayable(c.concernCode);
  const { id } = await ensureAccount(db, { code, name: `${c.concernCode} — customer credit payable`, type: 'LIABILITY', kind: 'CUSTOMER_PAYABLE', concernId: c.concernId });
  return { id, code };
}

/**
 * Stage 5: the takeover receivable of a concern (asset) — Dr when a lender is paid, Cr when converted / repaid. Created on
 * first use (0031 cannot seed a value added to account_kind in the same migration run). Every posting touching it names
 * its takeover (ledger_transactions.takeover_id — DB).
 */
export async function ensureTakeoverReceivableAccount(db: DbOrTx, c: { concernId: string; concernCode: string }): Promise<{ id: string; code: string }> {
  const code = accountCode.takeoverReceivable(c.concernCode);
  const { id } = await ensureAccount(db, { code, name: `${c.concernCode} — takeover receivable`, type: 'ASSET', kind: 'TAKEOVER_RECEIVABLE', concernId: c.concernId });
  return { id, code };
}

/** Stage 3b: MMGC's own gold at a branch (purchases, D). */
export async function ensureStockGoldAccount(db: DbOrTx, branchId: string): Promise<{ id: string; code: string }> {
  const [b] = await db.select({ code: branches.code, name: branches.name }).from(branches).where(eq(branches.id, branchId));
  if (!b) throw new NotFoundError('This branch was not found.');
  const code = accountCode.stockGold(b.code);
  const { id } = await ensureAccount(db, { code, name: `Gold stock — ${b.name}`, type: 'ASSET', kind: 'STOCK_GOLD', branchId });
  return { id, code };
}

const bankAccountSchema = z.object({
  name: z.string().trim().min(2, 'Enter a name for the account').max(80),
  bankName: z.string().trim().min(2, 'Enter the bank').max(80),
  last4: z.string().trim().regex(/^[0-9]{4}$/, 'Enter the last 4 digits of the account number'),
});

/** ledger.accounts.manage (D-2: MD): adds a bank account to the chart (BANK:<id>; only the last 4 digits are kept). Audit 'ledger.account_added'. */
export async function addBankAccount(db: DbOrTx, actor: Actor, input: unknown): Promise<{ id: string; code: string }> {
  assertCan(actor, 'ledger.accounts.manage');
  const v = parseInput(bankAccountSchema, input);
  return db.transaction(async (tx) => {
    const code = accountCode.bank(randomUUID());
    const { id } = await ensureAccount(tx, { code, name: v.name, type: 'ASSET', kind: 'BANK', bankName: v.bankName, bankAccountLast4: v.last4 });
    await tx.update(ledgerAccounts).set({ createdBy: actor.staffId }).where(eq(ledgerAccounts.id, id));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'ledger.account_added', entityType: 'ledger_account', entityId: id,
      after: { code, name: v.name, bankName: v.bankName }, ip: actor.ip,
    });
    return { id, code };
  });
}

/**
 * Accounts a payout may come from: active CASH accounts of the branch (CASH) or active BANK accounts (BANK / UPI).
 * Read-only (safe on page loads); the branch cash account is created when a payout is prepared (ensureBranchCashAccount).
 */
export async function payoutSourceAccounts(db: DbOrTx, branchId: string): Promise<{ id: string; code: string; name: string; kind: AccountKind; bankName: string | null; last4: string | null }[]> {
  return db
    .select({ id: ledgerAccounts.id, code: ledgerAccounts.code, name: ledgerAccounts.name, kind: ledgerAccounts.kind, bankName: ledgerAccounts.bankName, last4: ledgerAccounts.bankAccountLast4 })
    .from(ledgerAccounts)
    .where(and(
      eq(ledgerAccounts.active, true),
      // Stage 5 (PO v6 stage5 Q1): an account Accounts marked unavailable is never offered.
      eq(ledgerAccounts.unavailable, false),
      or(and(eq(ledgerAccounts.kind, 'CASH'), eq(ledgerAccounts.branchId, branchId)), eq(ledgerAccounts.kind, 'BANK')),
    ))
    .orderBy(asc(ledgerAccounts.kind), asc(ledgerAccounts.name));
}

// ---------- Imported loans' opening balances ----------

/**
 * Posts one imported loan's OPENING_BALANCE event (postOpeningBalance), serialised per loan by an advisory lock.
 * I-2: idempotent per loan EVENT — once any posting has come from the event (source 'loan_event' + the event's id),
 * the event is consumed, whether or not that posting was later reversed: the event is immutable, so posting it again
 * would only undo the MD-approved reversal with the same figures. A corrected figure needs a new event.
 * Returns the posting, or null when skipped (already posted, or principal and interest both zero). actor null = the system.
 */
export async function postLoanOpeningBalance(db: DbOrTx, actor: Actor | null, loanId: string): Promise<PostedTransaction | null> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`ledger.opening:${loanId}`}, 0))`);
    const [l] = await tx
      .select({
        id: loans.id, subHead: loans.subHead, type: loans.type, concernId: loans.concernId, concernCode: concerns.code, branchId: customers.branchId,
      })
      .from(loans)
      .innerJoin(concerns, eq(concerns.id, loans.concernId))
      .innerJoin(customers, eq(customers.id, loans.customerId))
      .where(eq(loans.id, loanId));
    const events = l ? await tx.select({
      id: loanEvents.id, seq: loanEvents.seq, kind: loanEvents.kind, eventDate: loanEvents.eventDate, principalPaise: loanEvents.principalPaise,
      interestPaise: loanEvents.interestPaise, payload: loanEvents.payload,
    }).from(loanEvents).where(eq(loanEvents.loanId, loanId)) : [];
    const ob = events.find((e) => e.kind === 'OPENING_BALANCE');
    if (!l || !ob) throw new NotFoundError('This loan has no opening balance to post.');
    const [consumed] = await tx
      .select({ id: ledgerTransactions.id })
      .from(ledgerTransactions)
      .where(and(eq(ledgerTransactions.loanId, loanId), eq(ledgerTransactions.sourceType, 'loan_event'), eq(ledgerTransactions.sourceId, ob.id)))
      .limit(1);
    if (consumed) return null;
    // I3: the same figures as every balance screen (domain openingBalanceOf: one opening event, valid, nothing else yet).
    let sheet: ReturnType<typeof openingBalanceOf>;
    try {
      sheet = openingBalanceOf(events);
    } catch (e) {
      if (e instanceof LoanEventError) throw new ValidationError('This imported loan’s opening balance cannot be read, so it cannot be posted.');
      throw e;
    }
    if (sheet.totalPaise === 0n) return null;
    await ensureLoanAccounts(tx, { concernId: l.concernId, concernCode: l.concernCode, loanType: l.type });
    await ensureAccount(tx, { code: accountCode.openingEquity(l.concernCode), name: `${l.concernCode} opening equity`, type: 'EQUITY', kind: 'OTHER', concernId: l.concernId });
    const posted = await post(tx, actor, postOpeningBalance({
      loanId: l.id, subHead: l.subHead, concernId: l.concernId, concernCode: l.concernCode, loanType: l.type, branchId: l.branchId,
      businessDate: ob.eventDate, principalPaise: sheet.principalPaise, interestPaise: sheet.interestPaise, loanEventId: ob.id,
    }));
    await recordAudit(tx, {
      actorStaffId: actor?.staffId ?? null, action: 'ledger.opening_balance_posted', entityType: 'loan', entityId: l.id,
      after: { subHead: l.subHead, principalPaise: sheet.principalPaise, interestPaise: sheet.interestPaise, transactionId: posted.transactionId, txnNo: posted.txnNo },
      ip: actor?.ip ?? null,
    });
    return posted;
  });
}
