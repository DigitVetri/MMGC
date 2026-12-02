// Owner: 3b track C. The closure slip (MD wording when a FINAL CLOSURE_SLIP template exists, else a fixed layout) and the
// part-release slip (fixed layout). Pure: data in, PDF bytes out. Keep the signatures (s3b-contracts-report.md appendix).
import { NONE, pdfDate, pdfDateTime, pdfGrams, pdfMoney } from './format';
import { COLORS, SIGNATURE_BLOCK_HEIGHT, bullets, fields, finishDoc, heading, paragraph, signatures, startDoc, table, write, type Doc } from './layout';
import { templateBlocks } from './render';
import type { RenderOptions, TemplateVersionRow } from './types';
import { amountInWords } from './words';

/** One jewel on a slip (weights in mg, shown in grams). */
export interface SlipJewel {
  lineNo: number;
  description: string;
  category: string;
  grossMg: number;
  netMg: number;
  purityPpt: number;
}

/** What the renderer needs (track C fills this in; amounts bigint paise, dates YYYY-MM-DD shown as "1 Dec 2026"). */
export interface ClosureSlipData {
  kind: 'CLOSURE_SLIP' | 'PART_RELEASE_SLIP';
  /** The source row the document is for (document_jobs source). */
  source: { type: string; id: string };
  branchName: string;
  customer: { name: string; cid: string };
  loan: { subHead: string; loanDate: string | null; principalPaise: bigint };
  /** The closure / part-release date. */
  date: string;
  generatedAt: Date;
  /** What the settling payment(s) paid, by bucket (Principal, Interest, Penal) — empty when nothing was paid. */
  settlement: { label: string; paise: bigint }[];
  amountSettledPaise: bigint;
  /** The receipts that paid it (A's receipt numbers). */
  receiptNos: string[];
  /** CLOSURE_SLIP: the lot's jewels handed back; PART_RELEASE_SLIP: the jewels released. */
  jewels: SlipJewel[];
  lotNo: string | null;
  /** PART_RELEASE_SLIP: the request, the jewels kept and the principal left. */
  partRelease: { requestRef: string; keptJewels: SlipJewel[]; principalAfterPaise: bigint } | null;
}

const TOKEN = /\{\{\s*([A-Za-z][A-Za-z0-9]*)\s*\}\}/g;
const fill = (text: string, values: Record<string, string>) => text.replace(TOKEN, (all, name: string) => values[name] ?? all);
const totalNet = (js: readonly SlipJewel[]) => js.reduce((t, j) => t + j.netMg, 0);

function jewelRows(doc: Doc, jewels: readonly SlipJewel[]): void {
  if (jewels.length === 0) {
    paragraph(doc, 'No jewels.', { color: COLORS.muted });
    return;
  }
  table(doc, [
    { header: '#', width: 26, align: 'right' }, { header: 'Description', width: 190 }, { header: 'Gross', width: 80, align: 'right' },
    { header: 'Net', width: 80, align: 'right' }, { header: 'Purity', width: 60, align: 'right' },
  ], jewels.map((j) => [String(j.lineNo), `${j.description}\n${j.category}`, pdfGrams(j.grossMg), pdfGrams(j.netMg), String(j.purityPpt)]),
  ['', `Total (${jewels.length} ${jewels.length === 1 ? 'item' : 'items'})`, pdfGrams(jewels.reduce((t, j) => t + j.grossMg, 0)), pdfGrams(totalNet(jewels)), '']);
}

function settlementRows(doc: Doc, data: ClosureSlipData): void {
  if (data.settlement.length === 0) {
    paragraph(doc, 'Nothing was paid at this step.', { color: COLORS.muted });
    return;
  }
  table(doc, [{ header: 'Part', width: 300 }, { header: 'Amount', width: 160, align: 'right' }],
    data.settlement.map((s) => [s.label, pdfMoney(s.paise)]), ['Total', pdfMoney(data.amountSettledPaise)]);
}

/** The text each {{placeholder}} of a CLOSURE_SLIP template becomes (tables on their own line become tables). */
export function closureSlipValues(data: ClosureSlipData, opts: RenderOptions): Record<string, string> {
  return {
    companyName: opts.branding.companyName, companyLegalName: opts.branding.companyLegalName, companyAddress: opts.branding.companyAddress,
    branchName: data.branchName, customerName: data.customer.name, customerCid: data.customer.cid, loanNo: data.loan.subHead,
    closureDate: pdfDate(data.date), amountSettled: pdfMoney(data.amountSettledPaise),
    settlementTable: data.settlement.map((s) => `${s.label} ${pdfMoney(s.paise)}`).join('; ') || NONE,
    jewelTable: data.jewels.map((j) => `${j.lineNo}. ${j.description}, net ${pdfGrams(j.netMg)}`).join('; ') || NONE,
    totalNetWeight: pdfGrams(totalNet(data.jewels)),
  };
}

/** Renders the document; `template` is the MD's FINAL version for the MD-worded kinds (null for a fixed layout). */
export async function renderClosureSlip(data: ClosureSlipData, template: TemplateVersionRow | null, opts: RenderOptions): Promise<Uint8Array> {
  const closure = data.kind === 'CLOSURE_SLIP';
  const o: RenderOptions = { ...opts, draft: opts.draft || (template?.isDraft ?? false) };
  const meta = {
    title: closure ? 'Loan closure slip' : 'Part-release slip',
    subtitle: `Loan ${data.loan.subHead} · ${pdfDate(data.date)} · Branch: ${data.branchName}`,
    footer: `${o.branding.companyName} · ${closure ? 'Closure slip' : 'Part-release slip'} ${data.loan.subHead}${template ? ` · template v${template.version}` : ''}`,
    createdAt: data.generatedAt,
  };
  const doc = startDoc(o, meta);
  if (closure && template) {
    const values = closureSlipValues(data, o);
    for (const b of templateBlocks(template.body)) {
      if (b.kind === 'heading') { heading(doc, fill(b.text, values)); continue; }
      const only = /^\{\{\s*([A-Za-z]+)\s*\}\}$/.exec(b.text.trim())?.[1];
      if (only === 'jewelTable') jewelRows(doc, data.jewels);
      else if (only === 'settlementTable') settlementRows(doc, data);
      else paragraph(doc, fill(b.text, values));
    }
    signatures(doc, [`Customer: ${data.customer.name}`, `For ${o.branding.companyLegalName}`]);
    return finishDoc(doc, o, meta);
  }
  fields(doc, [
    ['Customer', data.customer.name], ['Customer ID', data.customer.cid],
    ['Loan number', data.loan.subHead], ['Loan date', data.loan.loanDate ? pdfDate(data.loan.loanDate) : NONE],
    ['Amount lent', pdfMoney(data.loan.principalPaise)], [closure ? 'Closed on' : 'Released on', pdfDate(data.date)],
    ['Gold lot', data.lotNo ?? NONE], ['Receipts', data.receiptNos.length ? data.receiptNos.join(', ') : NONE],
    ...(data.partRelease ? [['Request', data.partRelease.requestRef] as [string, string]] : []),
  ]);
  heading(doc, closure ? 'Amount settled' : 'Amount paid for the release');
  write(doc, pdfMoney(data.amountSettledPaise), { bold: true, size: 20, color: COLORS.navy }, doc.page.margins.left, doc.y);
  write(doc, amountInWords(data.amountSettledPaise), { size: 10.5 });
  doc.moveDown(0.8);
  settlementRows(doc, data);
  heading(doc, closure ? 'Jewels to hand back' : 'Jewels released');
  jewelRows(doc, data.jewels);
  if (data.partRelease) {
    heading(doc, 'Jewels kept with the loan');
    jewelRows(doc, data.partRelease.keptJewels);
    paragraph(doc, `Principal still owed after the release: ${pdfMoney(data.partRelease.principalAfterPaise)}.`);
  }
  bullets(doc, [
    closure
      ? 'The loan is closed. The gold is handed back in front of the customer, weighed and photographed, with a second staff member as witness.'
      : 'The jewels above leave the loan. They are handed back in front of the customer, weighed and photographed, with a second staff member as witness.',
  ]);
  paragraph(doc, `Generated ${pdfDateTime(data.generatedAt)}.`, { color: COLORS.muted, size: 9 }, SIGNATURE_BLOCK_HEIGHT);
  signatures(doc, [`Customer: ${data.customer.name}`, `For ${o.branding.companyLegalName}`]);
  return finishDoc(doc, o, meta);
}

/** templates.manage preview: renders unsaved wording with clearly fake sample data (always DRAFT). */
export async function previewClosureSlip(template: TemplateVersionRow, opts: RenderOptions): Promise<Uint8Array> {
  return renderClosureSlip(SAMPLE, template, { ...opts, draft: true });
}

/** Clearly fake sample data (preview only). */
const SAMPLE: ClosureSlipData = {
  kind: 'CLOSURE_SLIP', source: { type: 'sample', id: '00000000-0000-4000-8000-000000000000' }, branchName: 'Sample branch',
  customer: { name: 'Sample Customer', cid: 'CID0000' }, loan: { subHead: 'SAMPLE-1', loanDate: '2026-01-15', principalPaise: 5_000_000n },
  date: '2026-03-20', generatedAt: new Date('2026-03-20T10:00:00+05:30'),
  settlement: [{ label: 'Principal', paise: 5_000_000n }, { label: 'Interest', paise: 98_630n }, { label: 'Penal', paise: 0n }],
  amountSettledPaise: 5_098_630n, receiptNos: ['SMP-R000001'],
  jewels: [{ lineNo: 1, description: 'Sample chain', category: 'CHAIN', grossMg: 12_500, netMg: 12_000, purityPpt: 916 }],
  lotNo: 'LOT000000', partRelease: null,
};
