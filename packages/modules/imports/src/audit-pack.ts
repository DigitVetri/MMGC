// Stage 8 · F — the audit pack (PDF §13.3 "a one-click audit pack for any period"; §8.3 "Audit pack"): one Excel workbook of
// the period's registers — ledger postings, receipts, payouts, expenses, journals, daily closes, complaints and the audit
// trail. Identity numbers are never included. Downloaded by an MD, the Accounts Head or Compliance; each download recorded.
import ExcelJS from 'exceljs';
import { sql, type DbOrTx } from '@mmgc/db';
import { formatINR } from '@mmgc/domain';
import { ValidationError, assertCan, isAccountsHead, recordAudit, type Actor } from '@mmgc/platform';

const ISO = /^\d{4}-\d{2}-\d{2}$/;
type Row = Record<string, unknown>;
const inr = (v: unknown) => (v === null || v === undefined ? '' : formatINR(BigInt(String(v)), { paise: 'always' }));

interface Sheet { name: string; columns: { header: string; key: string; width: number; money?: boolean }[]; rows: Row[] }

async function sheets(db: DbOrTx, from: string, to: string): Promise<Sheet[]> {
  const q = async (s: ReturnType<typeof sql>) => (await db.execute(s)).rows as Row[];
  const tsFrom = sql`(${from}::date)::timestamp AT TIME ZONE 'Asia/Kolkata'`;
  const tsTo = sql`(${to}::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'`;
  return [
    { name: 'Ledger', columns: [{ header: 'Txn no.', key: 'txn_no', width: 12 }, { header: 'Date', key: 'date', width: 12 }, { header: 'Kind', key: 'kind', width: 18 }, { header: 'Branch', key: 'branch', width: 18 },
      { header: 'Narration', key: 'narration', width: 50 }, { header: 'Account', key: 'account', width: 34 }, { header: 'Debit', key: 'dr', width: 16, money: true }, { header: 'Credit', key: 'cr', width: 16, money: true }],
    rows: await q(sql`SELECT t.txn_no, t.business_date::text AS date, t.kind::text AS kind, b.name AS branch, t.narration, a.name AS account,
        CASE WHEN e.side = 'DR' THEN e.amount_paise::text END AS dr, CASE WHEN e.side = 'CR' THEN e.amount_paise::text END AS cr
      FROM ledger_transactions t JOIN ledger_entries e ON e.transaction_id = t.id JOIN ledger_accounts a ON a.id = e.account_id LEFT JOIN branches b ON b.id = t.branch_id
      WHERE t.business_date BETWEEN ${from} AND ${to} ORDER BY t.business_date, t.txn_no, CASE WHEN e.side = 'DR' THEN 0 ELSE 1 END`) },
    { name: 'Receipts', columns: [{ header: 'Receipt', key: 'receipt_no', width: 16 }, { header: 'Date', key: 'date', width: 12 }, { header: 'Customer', key: 'cid', width: 14 }, { header: 'Loan', key: 'loan', width: 14 },
      { header: 'Mode', key: 'mode', width: 10 }, { header: 'Amount', key: 'amount', width: 16, money: true }, { header: 'Reversed', key: 'reversed', width: 10 }],
    rows: await q(sql`SELECT p.receipt_no, p.business_date::text AS date, c.cid, l.sub_head AS loan, p.mode::text AS mode, p.amount_paise::text AS amount, CASE WHEN p.reversed_at IS NULL THEN '' ELSE 'yes' END AS reversed
      FROM payments p JOIN customers c ON c.id = p.customer_id JOIN loans l ON l.id = p.loan_id WHERE p.business_date BETWEEN ${from} AND ${to} ORDER BY p.business_date, p.receipt_no`) },
    { name: 'Payouts', columns: [{ header: 'Date', key: 'date', width: 12 }, { header: 'Purpose', key: 'purpose', width: 20 }, { header: 'Beneficiary', key: 'beneficiary', width: 30 }, { header: 'Mode', key: 'mode', width: 10 },
      { header: 'Amount', key: 'amount', width: 16, money: true }, { header: 'Status', key: 'status', width: 10 }, { header: 'Reference', key: 'reference', width: 20 }],
    rows: await q(sql`SELECT p.business_date::text AS date, p.purpose::text AS purpose, p.beneficiary_name AS beneficiary, p.mode::text AS mode, p.amount_paise::text AS amount, p.status::text AS status, p.reference
      FROM payouts p WHERE p.business_date BETWEEN ${from} AND ${to} ORDER BY p.business_date`) },
    { name: 'Expenses', columns: [{ header: 'Bill date', key: 'date', width: 12 }, { header: 'Head', key: 'head', width: 22 }, { header: 'Vendor', key: 'vendor', width: 24 }, { header: 'Bill no.', key: 'bill_no', width: 12 },
      { header: 'Description', key: 'description', width: 40 }, { header: 'Amount', key: 'amount', width: 16, money: true }, { header: 'TDS', key: 'tds', width: 12, money: true }, { header: 'Status', key: 'status', width: 10 },
      { header: 'Submitted by', key: 'submitter', width: 20 }, { header: 'Approved by', key: 'approver', width: 20 }],
    rows: await q(sql`SELECT e.bill_date::text AS date, a.name AS head, v.name AS vendor, e.bill_no, e.description, e.amount_paise::text AS amount, e.tds_paise::text AS tds, e.status, s.name AS submitter, ap.name AS approver
      FROM expenses e JOIN ledger_accounts a ON a.id = e.head_account_id LEFT JOIN vendors v ON v.id = e.vendor_id JOIN staff s ON s.id = e.submitted_by LEFT JOIN staff ap ON ap.id = e.approved_by
      WHERE e.created_at >= ${tsFrom} AND e.created_at < ${tsTo} ORDER BY e.created_at`) },
    { name: 'Journals', columns: [{ header: 'Date', key: 'date', width: 12 }, { header: 'Kind', key: 'kind', width: 12 }, { header: 'Reason', key: 'reason', width: 44 }, { header: 'Total', key: 'total', width: 16, money: true },
      { header: 'Status', key: 'status', width: 10 }, { header: 'Prepared by', key: 'preparer', width: 20 }, { header: 'Checked by', key: 'checker', width: 20 }, { header: 'OH', key: 'oh', width: 20 }],
    rows: await q(sql`SELECT j.business_date::text AS date, j.kind, j.reason, j.total_paise::text AS total, j.status, p.name AS preparer, c.name AS checker, o.name AS oh
      FROM manual_journals j JOIN staff p ON p.id = j.prepared_by LEFT JOIN staff c ON c.id = j.checked_by LEFT JOIN staff o ON o.id = j.oh_approved_by
      WHERE j.business_date BETWEEN ${from} AND ${to} ORDER BY j.business_date`) },
    { name: 'Daily closes', columns: [{ header: 'Date', key: 'date', width: 12 }, { header: 'Branch', key: 'branch', width: 20 }, { header: 'Status', key: 'status', width: 16 },
      { header: 'Accounts Head', key: 'head', width: 20 }, { header: 'OH', key: 'oh', width: 20 }, { header: 'Reopen reason', key: 'reopen', width: 40 }],
    rows: await q(sql`SELECT c.business_date::text AS date, b.name AS branch, c.status, h.name AS head, o.name AS oh, c.reopen_reason AS reopen
      FROM day_closes c JOIN branches b ON b.id = c.branch_id LEFT JOIN staff h ON h.id = c.accounts_signed_by LEFT JOIN staff o ON o.id = c.oh_signed_by
      WHERE c.business_date BETWEEN ${from} AND ${to} ORDER BY c.business_date, b.name`) },
    { name: 'Complaints', columns: [{ header: 'Logged', key: 'logged', width: 12 }, { header: 'Customer', key: 'cid', width: 14 }, { header: 'Complaint', key: 'description', width: 50 },
      { header: 'Owner', key: 'owner', width: 20 }, { header: 'Due', key: 'due', width: 12 }, { header: 'Status', key: 'status', width: 12 }, { header: 'Resolution', key: 'resolution', width: 50 }],
    rows: await q(sql`SELECT (x.created_at AT TIME ZONE 'Asia/Kolkata')::date::text AS logged, c.cid, x.description, s.name AS owner, x.due_date::text AS due, x.status::text AS status, x.resolution
      FROM complaints x JOIN customers c ON c.id = x.customer_id LEFT JOIN staff s ON s.id = x.owner_staff_id WHERE x.created_at >= ${tsFrom} AND x.created_at < ${tsTo} ORDER BY x.created_at`) },
    { name: 'Audit trail', columns: [{ header: 'Seq', key: 'seq', width: 10 }, { header: 'At (IST)', key: 'at', width: 20 }, { header: 'Who', key: 'who', width: 22 }, { header: 'Action', key: 'action', width: 34 },
      { header: 'Record', key: 'entity', width: 22 }, { header: 'Record id', key: 'entity_id', width: 38 }, { header: 'Reason', key: 'reason', width: 40 }],
    rows: await q(sql`SELECT l.seq::text AS seq, to_char(l.at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') AS at, s.name AS who, l.action, l.entity_type AS entity, l.entity_id, l.reason
      FROM audit_log l LEFT JOIN staff s ON s.id = l.actor_staff_id WHERE l.at >= ${tsFrom} AND l.at < ${tsTo} ORDER BY l.seq`) },
  ];
}

/** auditPack.download — the period's registers as one .xlsx; the download is recorded. */
export async function buildAuditPack(db: DbOrTx, actor: Actor, input: { from: string; to: string }): Promise<{ bytes: Uint8Array; fileName: string }> {
  assertCan(actor, 'auditPack.download');
  if (!actor.roles.includes('MD') && !actor.roles.includes('COMPLIANCE') && !(await isAccountsHead(db, actor.staffId))) {
    throw new ValidationError('The audit pack is downloaded by an MD, the Accounts Head or Compliance.');
  }
  const { from, to } = input;
  if (!ISO.test(from) || !ISO.test(to) || from > to) throw new ValidationError('Choose a period: the start on or before the end.');
  if ((Date.parse(to) - Date.parse(from)) / 864e5 > 400) throw new ValidationError('Choose a period of at most 400 days.');
  const wb = new ExcelJS.Workbook();
  wb.creator = 'MMGC-360';
  const cover = wb.addWorksheet('About');
  cover.columns = [{ width: 30 }, { width: 60 }];
  cover.addRow(['MMGC audit pack']).font = { bold: true, size: 14 };
  cover.addRow(['Period', `${from} to ${to}`]);
  cover.addRow(['Prepared', new Date().toISOString()]);
  cover.addRow(['Note', 'Identity numbers are not included. Money in rupees.']);
  for (const s of await sheets(db, from, to)) {
    const ws = wb.addWorksheet(s.name);
    ws.columns = s.columns.map((c) => ({ header: c.header, key: c.key, width: c.width }));
    ws.getRow(1).font = { bold: true };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    for (const r of s.rows) ws.addRow(Object.fromEntries(s.columns.map((c) => [c.key, c.money ? inr(r[c.key]) : (r[c.key] ?? '')])));
    cover.addRow([s.name, `${s.rows.length} rows`]);
  }
  const bytes = new Uint8Array(await wb.xlsx.writeBuffer());
  await recordAudit(db, { actorStaffId: actor.staffId, action: 'auditPack.downloaded', entityType: 'audit_pack', entityId: `${from}..${to}`, after: { from, to }, ip: actor.ip });
  return { bytes, fileName: `mmgc-audit-pack-${from}-to-${to}.xlsx` };
}
