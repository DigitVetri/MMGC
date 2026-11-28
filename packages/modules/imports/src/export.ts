/** The import report as an .xlsx: summary + totals, every issue with sheet / row / column, the subtotal check. */
import ExcelJS from 'exceljs';
import { LOAN_TYPES, formatINR } from '@mmgc/domain';
import type { SubtotalCheckRow } from './imports';
import type { ImportIssueRow, ImportReport } from './types';

const rupees = (p: bigint) => formatINR(p, { paise: 'always' });

function resolutionText(r: unknown): { status: string; decision: string; reason: string } {
  if (!r || typeof r !== 'object') return { status: 'Open', decision: '', reason: '' };
  const x = r as { action?: string; reason?: string | null; staffName?: string };
  const decision = x.action === 'ACCEPT' ? 'Accepted' : x.action === 'EXCLUDE' ? 'Row/customer left out' : x.action === 'MAP_ALIAS' ? `Linked to ${x.staffName ?? 'staff'}` : String(x.action ?? '');
  return { status: 'Decided', decision, reason: x.reason ?? '' };
}

export async function buildReportWorkbook(input: { report: ImportReport; issues: ImportIssueRow[]; checks: SubtotalCheckRow[] }): Promise<Uint8Array> {
  const { report, issues, checks } = input;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'MMGC-360';
  const bold = { font: { bold: true } };

  const s = wb.addWorksheet('Summary');
  s.columns = [{ width: 34 }, { width: 22 }, { width: 22 }, { width: 22 }, { width: 22 }];
  s.addRow(['File', report.batch.fileName]);
  s.addRow(['Status', report.batch.status]);
  s.addRow(['Uploaded by', report.batch.uploadedByName]);
  s.addRow(['Uploaded at', report.batch.uploadedAt.toISOString()]);
  s.addRow(['Accepted by', report.batch.acceptedByName ?? '']);
  s.addRow([]);
  s.addRow(['Blocking issues (BLOCKER)', report.issueCounts.BLOCKER]);
  s.addRow(['Warnings', report.issueCounts.WARNING]);
  s.addRow(['Notes (INFO)', report.issueCounts.INFO]);
  s.addRow(['Blocking issues without a decision', report.unresolvedBlockers]);
  s.addRow([]);
  if (report.totals) {
    s.addRow(['Customers', report.totals.customers]);
    s.addRow(['Loans', report.totals.loans]);
    s.addRow([]);
    s.addRow(['Loan type', 'Loans', 'Principal', 'Pending principal', 'Pending interest']).eachCell((c) => { c.style = bold; });
    for (const t of LOAN_TYPES) {
      const v = report.totals.byType[t];
      s.addRow([t, v.loans, rupees(v.principalPaise), rupees(v.pendingPrincipalPaise), rupees(v.pendingInterestPaise)]);
    }
  }
  if (report.explanations.length) {
    s.addRow([]);
    s.addRow(['AI explanation (suggestions only)', 'Issue type', 'Suggested fix']).eachCell((c) => { c.style = bold; });
    for (const e of report.explanations) s.addRow([e.summary, e.code, e.suggestedFix ?? '']);
  }

  const i = wb.addWorksheet('Issues');
  i.columns = [
    { header: 'Severity', width: 10 }, { header: 'Issue type', width: 28 }, { header: 'Sheet', width: 16 }, { header: 'Row', width: 7 },
    { header: 'Column', width: 22 }, { header: 'What is wrong', width: 70 }, { header: 'Suggested fix', width: 60 },
    { header: 'Status', width: 10 }, { header: 'Decision', width: 22 }, { header: 'Reason', width: 40 },
  ];
  i.getRow(1).font = { bold: true };
  i.views = [{ state: 'frozen', ySplit: 1 }];
  for (const x of issues) {
    const r = resolutionText(x.resolution);
    const fix = (x.suggestion as { fix?: string } | null)?.fix ?? '';
    i.addRow([x.severity, x.code, x.sheet ?? '', x.rowNumber ?? '', x.column ?? '', x.message, fix, r.status, r.decision, r.reason]);
  }
  i.autoFilter = { from: 'A1', to: 'J1' };

  const c = wb.addWorksheet('Subtotal check');
  c.columns = [
    { header: 'Sheet', width: 16 }, { header: 'Row', width: 7 }, { header: 'CID', width: 12 }, { header: 'Column', width: 22 },
    { header: 'Sheet says', width: 18 }, { header: 'Loan rows add up to', width: 20 }, { header: 'Difference', width: 16 }, { header: 'Match', width: 8 },
  ];
  c.getRow(1).font = { bold: true };
  for (const x of checks) {
    c.addRow([x.sheet, x.rowNumber, x.cid ?? 'Whole sheet', x.column, rupees(x.sheetPaise), rupees(x.computedPaise), rupees(x.sheetPaise - x.computedPaise), x.ok ? 'Yes' : 'NO']);
  }
  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf as ArrayBuffer);
}
