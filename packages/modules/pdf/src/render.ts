// Owner: 3a track E (PDFs + templates). Server-side renderers (pdfkit — see layout.ts for the choice). Pure: data in,
// PDF bytes out. Signatures are the 3a contract.
import type { TemplatePlaceholder } from '@mmgc/domain';
import { NONE, PAYOUT_MODE_LABEL, TEST_METHOD_LABEL, pdfDate, pdfDateTime, pdfGrams, pdfMoney, pdfPercent } from './format';
import {
  COLORS, SIGNATURE_BLOCK_HEIGHT, bullets, fields, finishDoc, heading, paragraph, signatures, startDoc, table, write, type Cell, type Column,
  type Doc,
} from './layout';
import { schemeTermsLines } from './terms';
import { PLACEHOLDER_WORDING } from './wording';
import type { AgreementData, AppraisalSlipData, PdfJewelLine, ReceiptData, RenderOptions, TemplateVersionRow } from './types';
import { amountInWords } from './words';

export { amountInWords, indianNumberWords } from './words';
export { interestRateText, schemeTermsLines, tenureEndDate, tenureText } from './terms';
export { mmgcLogoPng } from './layout';
export { NONE } from './format';
export { PLACEHOLDER_WORDING } from './wording';

/** Printed on every page while PLACEHOLDER_WORDING is not confirmed by MMGC. */
const wordingNote = (): string | undefined => (PLACEHOLDER_WORDING.confirmedByMmgc ? undefined : PLACEHOLDER_WORDING.draftNote);

export type TemplateBlock = { kind: 'heading'; text: string } | { kind: 'paragraph'; text: string };

/** Body text → blocks: blank lines separate blocks; a block's "## " first line is a heading, the rest a paragraph. */
export function templateBlocks(body: string): TemplateBlock[] {
  const out: TemplateBlock[] = [];
  for (const raw of body.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/)) {
    const lines = raw.split('\n').map((l) => l.trimEnd());
    while (lines.length && lines[0]!.trim() === '') lines.shift();
    while (lines.length && lines.at(-1)!.trim() === '') lines.pop();
    if (lines.length === 0) continue;
    if (lines[0]!.startsWith('## ')) {
      out.push({ kind: 'heading', text: lines.shift()!.slice(3).trim() });
      if (lines.length) out.push({ kind: 'paragraph', text: lines.join('\n') });
    } else out.push({ kind: 'paragraph', text: lines.join('\n') });
  }
  return out;
}

const TOKEN = /\{\{\s*([A-Za-z][A-Za-z0-9]*)\s*\}\}/g;
const fill = (text: string, values: Record<string, string>) => text.replace(TOKEN, (all, name: string) => values[name] ?? all);

const jewelInline = (jewels: PdfJewelLine[]) =>
  jewels.map((j) => `${j.lineNo}. ${j.description} (${j.category}), net ${pdfGrams(j.netMg)}, purity ${j.purityPpt}`).join('; ');

/** The text each {{placeholder}} of an agreement becomes (jewelTable/schemeTerms on their own line become a table / list). */
export function agreementValues(data: AgreementData, opts: RenderOptions): Record<TemplatePlaceholder, string> {
  const { branding } = opts;
  return {
    companyName: branding.companyName,
    companyLegalName: branding.companyLegalName,
    companyAddress: branding.companyAddress,
    branchName: data.branchName,
    customerName: data.customer.name,
    customerCid: data.customer.cid,
    customerAddress: data.customer.address || NONE,
    loanNo: data.loan.subHead,
    loanDate: pdfDate(data.loan.loanDate),
    principal: pdfMoney(data.loan.principalPaise),
    principalInWords: amountInWords(data.loan.principalPaise),
    schemeName: data.loan.schemeName,
    interestRate: data.loan.interestRateText,
    tenure: data.loan.tenureText,
    tenureEndDate: pdfDate(data.loan.tenureEndDate),
    schemeTerms: schemeTermsLines(data.loan.terms, { tenureEndDate: data.loan.tenureEndDate }).join(' '),
    totalNetWeight: pdfGrams(data.gold.totalNetMg),
    metalValue: pdfMoney(data.gold.metalValuePaise),
    goldRateDate: pdfDate(data.gold.goldRateDate),
    jewelTable: jewelInline(data.gold.jewels),
    // Not part of AgreementData (the agreement is rendered from the loan, not the payout); refused by template validation.
    payoutMode: NONE,
    payoutReference: NONE,
  };
}

function jewelTable(doc: Doc, jewels: PdfJewelLine[], o: { photos: boolean; testMethod: boolean }): void {
  const cols: Column[] = [
    { header: '#', width: 22, align: 'right' },
    ...(o.photos ? [{ header: 'Photo', width: 50 }] : []),
    { header: 'Description', width: 120 },
    { header: 'Gross', width: 58, align: 'right' as const },
    { header: 'Stone', width: 52, align: 'right' as const },
    { header: 'Net', width: 58, align: 'right' as const },
    { header: 'Purity', width: 42, align: 'right' as const },
    ...(o.testMethod ? [{ header: 'Test', width: 56 }] : []),
    { header: 'HUID', width: 48 },
  ];
  const rows: Cell[][] = jewels.map((j) => [
    String(j.lineNo),
    // null = no photo taken; bytes that are not a PNG/JPEG (e.g. empty) = a photo exists but could not be printed.
    ...(o.photos ? [{ image: j.thumbnail, missing: j.thumbnail === null ? 'No photo' : 'Photo could not be printed' }] : []),
    `${j.description}\n${j.category}`,
    pdfGrams(j.grossMg),
    pdfGrams(j.stoneMg),
    pdfGrams(j.netMg),
    String(j.purityPpt),
    ...(o.testMethod ? [TEST_METHOD_LABEL[j.testMethod]] : []),
    j.huid ?? NONE,
  ]);
  const sum = (k: 'grossMg' | 'stoneMg' | 'netMg') => jewels.reduce((s, j) => s + j[k], 0);
  const total = [
    '', ...(o.photos ? [''] : []), `Total (${jewels.length} ${jewels.length === 1 ? 'item' : 'items'})`,
    pdfGrams(sum('grossMg')), pdfGrams(sum('stoneMg')), pdfGrams(sum('netMg')), '', ...(o.testMethod ? [''] : []), '',
  ];
  table(doc, cols, rows, total);
}

/** Loan agreement from a template version (fills {{placeholders}}; DRAFT watermark when template.isDraft or opts.draft). */
export async function renderAgreement(data: AgreementData, template: TemplateVersionRow, opts: RenderOptions): Promise<Uint8Array> {
  const o: RenderOptions = { ...opts, draft: opts.draft || template.isDraft };
  const meta = {
    title: 'Gold loan agreement',
    subtitle: `Loan ${data.loan.subHead} · ${pdfDate(data.loan.loanDate)} · Branch: ${data.branchName}`,
    footer: `${o.branding.companyName} · Loan agreement ${data.loan.subHead} · template v${template.version}${template.isDraft ? ' (DRAFT)' : ''}`,
    createdAt: new Date(`${data.loan.loanDate}T00:00:00+05:30`),
    note: wordingNote(),
  };
  const doc = startDoc(o, meta);
  const values = agreementValues(data, o);
  const blocks = templateBlocks(template.body);
  for (const [i, b] of blocks.entries()) {
    if (b.kind === 'heading') {
      heading(doc, fill(b.text, values));
      continue;
    }
    const only = /^\{\{\s*([A-Za-z]+)\s*\}\}$/.exec(b.text.trim())?.[1];
    if (only === 'jewelTable') jewelTable(doc, data.gold.jewels, { photos: false, testMethod: false });
    else if (only === 'schemeTerms') bullets(doc, schemeTermsLines(data.loan.terms, { tenureEndDate: data.loan.tenureEndDate }));
    // The last paragraph stays on the page of the signature block, so the signatures never stand alone.
    else paragraph(doc, fill(b.text, values), {}, i === blocks.length - 1 ? SIGNATURE_BLOCK_HEIGHT : 0);
  }
  signatures(doc, PLACEHOLDER_WORDING.signatures.agreement(data.customer.name, o.branding.companyLegalName));
  return finishDoc(doc, o, meta);
}

/** Appraisal slip: jewels, weights, purity, photo thumbnails, value, LTV. */
export async function renderAppraisalSlip(data: AppraisalSlipData, opts: RenderOptions): Promise<Uint8Array> {
  const meta = {
    title: 'Appraisal slip',
    subtitle: `${data.customer.name} · ${data.customer.cid} · Branch: ${data.branchName}`,
    footer: `${opts.branding.companyName} · Appraisal slip ${data.appraisalId}`,
    createdAt: data.appraisedAt,
    note: wordingNote(),
  };
  const doc = startDoc(opts, meta);
  fields(doc, [
    ['Customer', data.customer.name], ['Customer ID', data.customer.cid],
    ['Appraised on', pdfDateTime(data.appraisedAt)], ['Appraiser', data.appraiserName],
    ['Branch', data.branchName], ['Loan number', data.loanSubHead ?? 'Not booked yet'],
    ['Appraisal reference', data.appraisalId], ['Gold rate date', pdfDate(data.goldRateDate)],
  ]);
  heading(doc, 'Jewels (weights in grams)');
  jewelTable(doc, data.jewels, { photos: true, testMethod: true });
  heading(doc, 'Value');
  fields(doc, [
    ['Total net weight', pdfGrams(data.totalNetMg)],
    ['Metal value', `${pdfMoney(data.metalValuePaise)} at the approved gold rate of ${pdfDate(data.goldRateDate)}`],
    ['Scheme', data.schemeName ?? NONE],
    ['Eligible amount', pdfMoney(data.eligiblePaise)],
    ['Loan-to-value at the eligible amount', data.ltvBps === null ? NONE : pdfPercent(data.ltvBps)],
  ]);
  signatures(doc, PLACEHOLDER_WORDING.signatures.slip(data.appraiserName, data.customer.name));
  return finishDoc(doc, opts, meta);
}

/** Payout receipt. */
export async function renderReceipt(data: ReceiptData, opts: RenderOptions): Promise<Uint8Array> {
  const meta = {
    title: 'Payout receipt',
    subtitle: `Loan ${data.loanSubHead} · Branch: ${data.branchName}`,
    footer: `${opts.branding.companyName} · Payout receipt ${data.payoutId}`,
    createdAt: data.paidAt,
    note: wordingNote(),
  };
  const doc = startDoc(opts, meta);
  fields(doc, [
    ['Receipt reference', data.payoutId], ['Paid on', pdfDateTime(data.paidAt)],
    ['Customer', data.customer.name], ['Customer ID', data.customer.cid],
    ['Loan number', data.loanSubHead], ['Branch', data.branchName],
  ]);
  heading(doc, 'Amount paid');
  write(doc, pdfMoney(data.amountPaise), { bold: true, size: 20, color: COLORS.navy }, doc.page.margins.left, doc.y);
  write(doc, amountInWords(data.amountPaise), { size: 10.5 });
  doc.moveDown(0.8);
  fields(doc, [
    ['Mode', PAYOUT_MODE_LABEL[data.mode]], ['Reference', data.reference ?? NONE],
    ['Prepared by', data.preparedByName], ['Checked by', data.checkedByName],
  ]);
  paragraph(doc, PLACEHOLDER_WORDING.receiptAcknowledgement(data.loanSubHead), {}, SIGNATURE_BLOCK_HEIGHT);
  signatures(doc, PLACEHOLDER_WORDING.signatures.receipt(data.customer.name, data.preparedByName, data.checkedByName));
  return finishDoc(doc, opts, meta);
}
