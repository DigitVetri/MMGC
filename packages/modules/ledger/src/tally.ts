// Stage 8 · G — Tally mapping and export; trial balance as of a date; profit and loss for a period.
//   mapping → Accounts enters each account's Tally ledger name (with the CA); every change audited.
//   export  → Tally Prime XML Journal vouchers for a period: voucher number = MMGC-360's transaction number; narration +
//             loan number and customer name; refused while any account used is unmapped ("Map … first"); download audited.
import { z } from 'zod';
import { eq, sql, tallyLedgerMap, type DbOrTx } from '@mmgc/db';
import { tallyVouchersXml, type TallyVoucher } from '@mmgc/domain';
import { ValidationError, assertCan, getSetting, parseInput, recordAudit, type Actor } from '@mmgc/platform';

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** accounts.mapping — set (or change) an account's Tally ledger. */
export async function setTallyMapping(db: DbOrTx, actor: Actor, input: { accountId: string; tallyLedger: string; tallyGroup?: string | null }) {
  assertCan(actor, 'accounts.mapping');
  const v = parseInput(z.object({ accountId: z.string().uuid(), tallyLedger: z.string().trim().min(1).max(120), tallyGroup: z.string().trim().max(120).nullish() }), input);
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(tallyLedgerMap).where(eq(tallyLedgerMap.accountId, v.accountId)).for('update');
    const row = { accountId: v.accountId, tallyLedger: v.tallyLedger, tallyGroup: v.tallyGroup || null, updatedBy: actor.staffId, updatedAt: new Date() };
    await tx.insert(tallyLedgerMap).values(row).onConflictDoUpdate({ target: tallyLedgerMap.accountId, set: { tallyLedger: row.tallyLedger, tallyGroup: row.tallyGroup, updatedBy: row.updatedBy, updatedAt: row.updatedAt } });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'tally.mapping_set', entityType: 'ledger_account', entityId: v.accountId,
      before: before ? { tallyLedger: before.tallyLedger, tallyGroup: before.tallyGroup } : undefined, after: { tallyLedger: row.tallyLedger, tallyGroup: row.tallyGroup }, ip: actor.ip,
    } as never);
  });
}

export interface MappingRow { id: string; code: string; name: string; type: string; kind: string; tally_ledger: string | null; tally_group: string | null; used: boolean }

/** accounts.reports — every active account with its Tally ledger (unmapped first, then by type). */
export async function tallyMappingList(db: DbOrTx, actor: Actor): Promise<MappingRow[]> {
  assertCan(actor, 'accounts.reports');
  return (await db.execute(sql`SELECT a.id, a.code, a.name, a.type::text AS type, a.kind::text AS kind, m.tally_ledger, m.tally_group,
      EXISTS (SELECT 1 FROM ledger_entries e WHERE e.account_id = a.id) AS used
    FROM ledger_accounts a LEFT JOIN tally_ledger_map m ON m.account_id = a.id WHERE a.active
    ORDER BY (m.tally_ledger IS NULL) DESC, a.type, a.name`)).rows as unknown as MappingRow[];
}

/** accounts.export — Tally Prime XML of every posting in the period (download recorded). */
export async function buildTallyExport(db: DbOrTx, actor: Actor, input: { from: string; to: string }): Promise<{ xml: string; fileName: string; vouchers: number }> {
  assertCan(actor, 'accounts.export');
  const { from, to } = input;
  if (!ISO.test(from) || !ISO.test(to) || from > to) throw new ValidationError('Choose a period: the start on or before the end.');
  const cfg = await getSetting(db, 'tally.export');
  if (!cfg) throw new ValidationError('An MD must set the Tally company name (as the CA gives it), in Settings.');
  const rows = (await db.execute(sql`SELECT t.id, t.txn_no::text AS txn_no, t.business_date::text AS date, t.narration, l.sub_head AS loan, c.full_name AS customer,
      a.name AS account, m.tally_ledger, e.side::text AS side, e.amount_paise::text AS amount
    FROM ledger_transactions t JOIN ledger_entries e ON e.transaction_id = t.id JOIN ledger_accounts a ON a.id = e.account_id
    LEFT JOIN tally_ledger_map m ON m.account_id = a.id LEFT JOIN loans l ON l.id = t.loan_id LEFT JOIN customers c ON c.id = l.customer_id
    WHERE t.business_date BETWEEN ${from} AND ${to} ORDER BY t.business_date, t.txn_no, CASE WHEN e.side = 'DR' THEN 0 ELSE 1 END`)).rows as {
    id: string; txn_no: string; date: string; narration: string; loan: string | null; customer: string | null; account: string; tally_ledger: string | null; side: 'DR' | 'CR'; amount: string;
  }[];
  const unmapped = [...new Set(rows.filter((r) => !r.tally_ledger).map((r) => r.account))];
  if (unmapped.length) throw new ValidationError(`Map ${unmapped.slice(0, 5).join(', ')}${unmapped.length > 5 ? ` and ${unmapped.length - 5} more` : ''} to a Tally ledger first.`);
  const byTxn = new Map<string, TallyVoucher>();
  for (const r of rows) {
    const v = byTxn.get(r.id) ?? { number: r.txn_no, date: r.date, narration: [r.narration, r.loan, r.customer].filter(Boolean).join(' · ').slice(0, 250), lines: [] };
    v.lines.push({ ledger: r.tally_ledger!, side: r.side, amountPaise: BigInt(r.amount) });
    byTxn.set(r.id, v);
  }
  const xml = tallyVouchersXml(cfg.companyName, [...byTxn.values()]);
  await recordAudit(db, { actorStaffId: actor.staffId, action: 'tally.exported', entityType: 'tally_export', entityId: `${from}..${to}`, after: { from, to, vouchers: byTxn.size }, ip: actor.ip });
  return { xml, fileName: `mmgc-tally-${from}-to-${to}.xml`, vouchers: byTxn.size };
}

export interface TbRow { id: string; code: string; name: string; type: string; debit: bigint; credit: bigint }

/** accounts.reports — balances of every account as of a date (debit or credit), with totals that must be equal. */
export async function trialBalanceAsOf(db: DbOrTx, actor: Actor, asOf: string): Promise<{ rows: TbRow[]; debit: bigint; credit: bigint }> {
  assertCan(actor, 'accounts.reports');
  if (!ISO.test(asOf)) throw new ValidationError('Choose a date.');
  const raw = (await db.execute(sql`SELECT a.id, a.code, a.name, a.type::text AS type,
      coalesce(sum(CASE WHEN e.side = 'DR' THEN e.amount_paise ELSE -e.amount_paise END), 0)::text AS bal
    FROM ledger_accounts a JOIN ledger_entries e ON e.account_id = a.id JOIN ledger_transactions t ON t.id = e.transaction_id
    WHERE t.business_date <= ${asOf} GROUP BY a.id ORDER BY a.type, a.name`)).rows as { id: string; code: string; name: string; type: string; bal: string }[];
  const rows = raw.map((r) => { const b = BigInt(r.bal); return { id: r.id, code: r.code, name: r.name, type: r.type, debit: b > 0n ? b : 0n, credit: b < 0n ? -b : 0n }; }).filter((r) => r.debit || r.credit);
  return { rows, debit: rows.reduce((s, r) => s + r.debit, 0n), credit: rows.reduce((s, r) => s + r.credit, 0n) };
}

/** accounts.reports — income and expense for a period (by account), and the net. */
export async function profitAndLoss(db: DbOrTx, actor: Actor, input: { from: string; to: string; branchId?: string | null }) {
  assertCan(actor, 'accounts.reports');
  const { from, to } = input;
  if (!ISO.test(from) || !ISO.test(to) || from > to) throw new ValidationError('Choose a period: the start on or before the end.');
  const rows = ((await db.execute(sql`SELECT a.id, a.name, a.type::text AS type,
      sum(CASE WHEN e.side = 'CR' THEN e.amount_paise ELSE -e.amount_paise END)::text AS net
    FROM ledger_entries e JOIN ledger_transactions t ON t.id = e.transaction_id JOIN ledger_accounts a ON a.id = e.account_id
    WHERE a.type IN ('INCOME', 'EXPENSE') AND t.business_date BETWEEN ${from} AND ${to} ${input.branchId ? sql`AND t.branch_id = ${input.branchId}` : sql``}
    GROUP BY a.id ORDER BY a.type DESC, a.name`)).rows as { id: string; name: string; type: string; net: string }[])
    .map((r) => ({ id: r.id, name: r.name, type: r.type as 'INCOME' | 'EXPENSE', amount: r.type === 'INCOME' ? BigInt(r.net) : -BigInt(r.net) }));
  const income = rows.filter((r) => r.type === 'INCOME').reduce((s, r) => s + r.amount, 0n);
  const expense = rows.filter((r) => r.type === 'EXPENSE').reduce((s, r) => s + r.amount, 0n);
  return { rows, incomePaise: income, expensePaise: expense, netPaise: income - expense };
}
