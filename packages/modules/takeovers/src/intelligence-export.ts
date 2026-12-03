// Stage 5 · E — the intelligence report as .xlsx (write-excel-file), audited; only what the screen shows (no customer data).
import { inArray, staff, branches, type DbOrTx } from '@mmgc/db';
import { recordAudit, type Actor } from '@mmgc/platform';
import writeXlsxFile, { type Sheet } from 'write-excel-file/node';
import { takeoverIntelligence } from './intelligence';

const rupees = (p: bigint | null) => (p === null ? '' : Number(p) / 100);
const pct = (b: number | null) => (b === null ? '' : b / 100);
const bold = (value: string) => ({ value, fontWeight: 'bold' as const });

/** takeover.intelligence.view. */
export async function exportTakeoverIntelligence(db: DbOrTx, actor: Actor, input: unknown): Promise<{ fileName: string; bytes: Uint8Array }> {
  const r = await takeoverIntelligence(db, actor, input);
  const names = new Map<string, string>();
  const ids = [...new Set([...r.byStaff.map((s) => s.staffId)])];
  if (ids.length) for (const s of await db.select({ id: staff.id, name: staff.name }).from(staff).where(inArray(staff.id, ids))) names.set(s.id, s.name);
  const bIds = r.byBranch.map((b) => b.branchId);
  if (bIds.length) for (const b of await db.select({ id: branches.id, name: branches.name }).from(branches).where(inArray(branches.id, bIds))) names.set(b.id, b.name);
  const cell = (v: string | number) => ({ value: v, ...(typeof v === 'number' ? { type: Number } : {}) });
  const sheets: Sheet<Buffer>[] = [
    { sheet: 'Summary', columns: [{ width: 36 }, { width: 18 }], data: [
      [bold('Takeover intelligence'), cell(`${r.from} to ${r.to}`)],
      [cell('Enquiry to takeover (%)'), cell(pct(r.enquiryToTakeoverBps))],
      [cell('Takeover to MMGC loan (%)'), cell(pct(r.takeoverToLoanBps))],
      [cell('Average rate difference (% a month)'), cell(pct(r.avgRateDifferenceBps))],
      [], [bold('Reason for switching'), bold('Takeovers')], ...r.switchReasons.map((s) => [cell(s.code), cell(s.count)]),
    ] },
    { sheet: 'By lender', columns: [{ width: 36 }, { width: 12 }, { width: 16 }, { width: 16 }, { width: 18 }], data: [
      ['Lender', 'Takeovers', 'Amount (₹)', 'Avg rate (% a month)', 'Loan per gram (₹)'].map(bold),
      ...r.byLender.map((l) => [cell(l.lenderName), cell(l.takeovers), cell(rupees(l.amountPaise)), cell(l.avgRateBpsPerMonth === null ? '' : l.avgRateBpsPerMonth / 100), cell(rupees(l.loanPerGramPaise))]),
    ] },
    { sheet: 'By branch', columns: [{ width: 30 }, { width: 12 }, { width: 16 }], data: [['Branch', 'Takeovers', 'Amount (₹)'].map(bold), ...r.byBranch.map((b) => [cell(names.get(b.branchId) ?? b.branchId), cell(b.takeovers), cell(rupees(b.amountPaise))])] },
    { sheet: 'By month', columns: [{ width: 12 }, { width: 12 }, { width: 16 }], data: [['Month', 'Takeovers', 'Amount (₹)'].map(bold), ...r.byMonth.map((m) => [cell(m.month), cell(m.takeovers), cell(rupees(m.amountPaise))])] },
    { sheet: 'By staff', columns: [{ width: 30 }, { width: 12 }], data: [['Raised by', 'Takeovers'].map(bold), ...r.byStaff.map((s) => [cell(names.get(s.staffId) ?? s.staffId), cell(s.takeovers)])] },
    { sheet: 'New lenders', columns: [{ width: 36 }, { width: 12 }, { width: 20 }], data: [['New lender', 'Fundings', 'Avg days to repay'].map(bold), ...r.newLenders.map((n) => [cell(n.lenderName), cell(n.fundings), cell(n.avgDaysToRepay ?? '')])] },
  ];
  const bytes = new Uint8Array(await writeXlsxFile(sheets).toBuffer());
  await recordAudit(db, { actorStaffId: actor.staffId, action: 'takeover.intelligence_exported', entityType: 'report', entityId: null, after: { from: r.from, to: r.to }, ip: actor.ip });
  return { fileName: `takeover-intelligence-${r.from}-to-${r.to}.xlsx`, bytes };
}
