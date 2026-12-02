// Owner: 3b track E. The EMI foreclosure quote (fixed layout — no MD wording). Keep the signatures
// (s3b-contracts-report.md appendix). The data interface is the track's own.
import { pdfDate, pdfDateTime, pdfMoney } from './format';
import { COLORS, bullets, fields, finishDoc, heading, paragraph, startDoc, table, write } from './layout';
import type { RenderOptions, TemplateVersionRow } from './types';
import { amountInWords } from './words';

/** What the renderer needs (amounts bigint paise, dates YYYY-MM-DD shown as "1 Dec 2026"). */
export interface ForeclosureQuoteData {
  kind: 'FORECLOSURE_QUOTE';
  /** The source row the document is for (document_jobs source). */
  source: { type: string; id: string };
  branchName: string;
  customer: { name: string; cid: string };
  loan: { subHead: string; loanTypeLabel: string; loanDate: string; principalPaise: bigint; schemeName: string };
  /** The day the quote is valid for (it changes the next day). */
  asOf: string;
  generatedAt: Date;
  allowed: boolean;
  refusal: string | null;
  principalPaise: bigint;
  interestPaise: bigint;
  feesPaise: bigint;
  chargePaise: bigint;
  totalPaise: bigint;
  /** The engine's plain-English lines (explain every number). */
  explain: string[];
}

/** Renders the quote; `template` is always null (fixed layout). */
export async function renderForeclosureQuote(data: ForeclosureQuoteData, _template: TemplateVersionRow | null, opts: RenderOptions): Promise<Uint8Array> {
  const meta = {
    title: 'Foreclosure quote',
    subtitle: `Loan ${data.loan.subHead} · Branch: ${data.branchName}`,
    footer: `${opts.branding.companyName} · Foreclosure quote ${data.loan.subHead} · ${pdfDate(data.asOf)}`,
    createdAt: data.generatedAt,
  };
  const doc = startDoc(opts, meta);
  fields(doc, [
    ['Customer', data.customer.name], ['Customer ID', data.customer.cid],
    ['Loan number', data.loan.subHead], ['Loan type', data.loan.loanTypeLabel],
    ['Loan date', pdfDate(data.loan.loanDate)], ['Amount lent', pdfMoney(data.loan.principalPaise)],
    ['Scheme', data.loan.schemeName], ['Valid on', pdfDate(data.asOf)],
  ]);
  heading(doc, 'Amount to close the loan');
  write(doc, pdfMoney(data.totalPaise), { bold: true, size: 20, color: COLORS.navy }, doc.page.margins.left, doc.y);
  write(doc, amountInWords(data.totalPaise), { size: 10.5 });
  doc.moveDown(0.8);
  table(doc, [{ header: 'Part', width: 300 }, { header: 'Amount', width: 160, align: 'right' }], [
    ['Principal still to repay', pdfMoney(data.principalPaise)],
    ['Interest', pdfMoney(data.interestPaise)],
    ['Charges owed', pdfMoney(data.feesPaise)],
    ['Foreclosure charge', pdfMoney(data.chargePaise)],
  ], ['Total', pdfMoney(data.totalPaise)]);
  if (!data.allowed && data.refusal) paragraph(doc, `Not yet possible: ${data.refusal}`, { color: COLORS.draft });
  heading(doc, 'How it is worked out');
  bullets(doc, data.explain);
  // Product owner, 3 Dec 2026: MMGC takes cash, UPI and bank transfer only.
  heading(doc, 'How to pay');
  paragraph(doc, 'Pay by cash, UPI or bank transfer. Cheques are not accepted.');
  paragraph(doc, `This quote is valid on ${pdfDate(data.asOf)} only. Generated ${pdfDateTime(data.generatedAt)}.`, { color: COLORS.muted, size: 9 });
  return finishDoc(doc, opts, meta);
}

/** The foreclosure quote has a fixed layout, so there is no wording to preview. */
export async function previewForeclosureQuote(_template: TemplateVersionRow, opts: RenderOptions): Promise<Uint8Array> {
  return renderForeclosureQuote(SAMPLE, null, { ...opts, draft: true });
}

/** Clearly fake sample data (preview only). */
const SAMPLE: ForeclosureQuoteData = {
  kind: 'FORECLOSURE_QUOTE', source: { type: 'sample', id: '00000000-0000-4000-8000-000000000000' }, branchName: 'Sample branch',
  customer: { name: 'Sample Customer', cid: 'CID0000' },
  loan: { subHead: 'SAMPLE-1', loanTypeLabel: 'Bike loan', loanDate: '2026-01-15', principalPaise: 10_000_000n, schemeName: 'Sample scheme' },
  asOf: '2026-03-20', generatedAt: new Date('2026-03-20T10:00:00+05:30'), allowed: true, refusal: null,
  principalPaise: 9_211_512n, interestPaise: 176_266n, feesPaise: 50_000n, chargePaise: 184_230n, totalPaise: 9_622_008n,
  explain: ['Sample figures only — not a real loan.'],
};
