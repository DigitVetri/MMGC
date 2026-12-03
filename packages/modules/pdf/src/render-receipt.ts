// Owner: 3b track A. The receipt PDF (receipt no, split, balance after, plain UPI QR for the next due via payments.upiVpa). Replace the bodies, keep the signatures
// (s3b-contracts-report.md appendix). The data interface is the track's own (extend it; nothing else reads it).
import QRCode from 'qrcode';
import type { PaymentMode } from '@mmgc/domain';
import { NONE, pdfDate, pdfDateTime, pdfMoney } from './format';
import { COLORS, SIGNATURE_BLOCK_HEIGHT, fields, finishDoc, heading, paragraph, signatures, startDoc, table, write, type Doc } from './layout';
import { PLACEHOLDER_WORDING } from './wording';
import { templateBlocks } from './render';
import type { RenderOptions, TemplateVersionRow } from './types';
import { amountInWords } from './words';

/** What the renderer needs (track A fills this in; amounts bigint paise, dates YYYY-MM-DD shown as "1 Dec 2026"). */
export interface PaymentReceiptData {
  kind: 'PAYMENT_RECEIPT';
  /** The source row the document is for (document_jobs source). */
  source: { type: string; id: string };
  branchName: string;
  receiptNo: string;
  /** The business date the payment counts from. */
  receiptDate: string;
  receivedAt: Date;
  receivedByName: string;
  customer: { name: string; cid: string };
  loanNo: string;
  mode: PaymentMode;
  /** UTR / bank reference (not personal data); null for cash. */
  reference: string | null;
  amountPaise: bigint;
  split: { interestPaise: bigint; penalPaise: bigint; feesPaise: bigint; principalPaise: bigint; excessPaise: bigint };
  /** Stage 6 · F (DV 6.203): interest / penal waived with this payment, shown as its own line (absent when none). */
  waivedPaise?: bigint;
  /** CUSTOMER_CREDIT | REFUND for an excess (MMGC 1.2: the customer's choice), else null. */
  excessHandling: 'CUSTOMER_CREDIT' | 'REFUND' | null;
  /**
   * The loan right after this payment (the engine's figures as of the receipt date). Final review I-3: an EMI loan
   * (`emi: true`) has charges and no penal; its total is what it owes now, never a closing amount.
   */
  balanceAfter: { principalPaise: bigint; interestPaise: bigint; penalPaise: bigint; feesPaise?: bigint; totalPaise: bigint; emi?: boolean };
  /** The customer's credit in this concern after the payment. */
  creditHeldPaise: bigint;
  /** The loan's next interest due (null when none is scheduled). */
  nextDue: { date: string | null; amountPaise: bigint } | null;
  /**
   * The plain UPI QR payload for the next due (upiPayUri); null when payments.upiVpa is not set (Stage 6 decides more)
   * or there is nothing due — the receipt then prints `upiQrHint`.
   */
  upiQr: string | null;
}

/**
 * Final review I-3: "Loan after this payment". Never a closing amount: the closing (minimum days, foreclosure charge)
 * is worked out at the counter. Gold: principal, interest, penal; EMI: principal still to repay, interest, charges.
 */
export function balanceRows(b: PaymentReceiptData['balanceAfter']): [string, string][] {
  if (b.emi) {
    return [
      ['Principal still to repay', pdfMoney(b.principalPaise)], ['Interest due', pdfMoney(b.interestPaise)], ['Charges due', pdfMoney(b.feesPaise ?? 0n)],
      ['Total owed after this payment (a foreclosure charge, if any, is extra)', pdfMoney(b.totalPaise)],
    ];
  }
  return [
    ['Principal', pdfMoney(b.principalPaise)], ['Interest due', pdfMoney(b.interestPaise)], ['Penal interest due', pdfMoney(b.penalPaise)],
    ['Total owed after this payment (closing charges, if any, are extra)', pdfMoney(b.totalPaise)],
  ];
}

const MODE_LABEL: Record<PaymentMode, string> = { CASH: 'Cash', UPI: 'UPI', BANK: 'Bank transfer' };

/** Rupees with two decimals for a UPI `am` (₹1,234.50 → "1234.50"). */
export const upiAmount = (paise: bigint): string => `${paise / 100n}.${String(paise % 100n).padStart(2, '0')}`;

/**
 * The plain UPI intent for paying `amountPaise` to MMGC (NPCI deep-link parameters; no personal data of the customer):
 * upi://pay?pa=<vpa>&pn=<company>&am=<rupees>&cu=INR&tn=<loan no>&tr=<receipt no>.
 */
export function upiPayUri(o: { vpa: string; payeeName: string; amountPaise: bigint; loanNo: string; receiptNo: string }): string {
  const q = new URLSearchParams({ pa: o.vpa, pn: o.payeeName, am: upiAmount(o.amountPaise), cu: 'INR', tn: `Loan ${o.loanNo}`, tr: o.receiptNo });
  return `upi://pay?${q.toString().replace(/\+/g, '%20')}`;
}

/** Printed where the QR would be while payments.upiVpa is unset or nothing is due. */
export const UPI_QR_HINT = 'UPI QR not printed: MMGC’s UPI id is not set in Settings yet (or nothing is due).';

const TOKEN = /\{\{\s*([A-Za-z][A-Za-z0-9]*)\s*\}\}/g;
const fill = (text: string, values: Record<string, string>) => text.replace(TOKEN, (all, name: string) => values[name] ?? all);

function splitRows(d: PaymentReceiptData): string[][] {
  const rows: string[][] = [];
  const add = (label: string, paise: bigint) => { if (paise > 0n) rows.push([label, pdfMoney(paise)]); };
  add('Interest', d.split.interestPaise);
  add('Penal interest', d.split.penalPaise);
  add('Charges', d.split.feesPaise);
  add('Principal', d.split.principalPaise);
  if (d.split.excessPaise > 0n) {
    rows.push([d.excessHandling === 'REFUND' ? 'Extra (to be refunded)' : 'Extra (kept as your credit)', pdfMoney(d.split.excessPaise)]);
  }
  if (d.waivedPaise !== undefined && d.waivedPaise > 0n) rows.push(['Waived (approved, not paid)', pdfMoney(d.waivedPaise)]);
  return rows;
}

/** The text each receipt {{placeholder}} becomes (TEMPLATE_PLACEHOLDERS_3B.PAYMENT_RECEIPT). */
export function receiptValues(d: PaymentReceiptData, opts: RenderOptions): Record<string, string> {
  return {
    companyName: opts.branding.companyName, companyLegalName: opts.branding.companyLegalName, companyAddress: opts.branding.companyAddress,
    branchName: d.branchName, customerName: d.customer.name, customerCid: d.customer.cid, loanNo: d.loanNo, receiptNo: d.receiptNo,
    receiptDate: pdfDate(d.receiptDate), paymentMode: MODE_LABEL[d.mode], paymentReference: d.reference ?? NONE, amountPaid: pdfMoney(d.amountPaise),
    amountInWords: amountInWords(d.amountPaise), allocationTable: splitRows(d).map(([a, b]) => `${a} ${b}`).join('; '),
    balanceAfter: pdfMoney(d.balanceAfter.totalPaise), creditHeld: pdfMoney(d.creditHeldPaise),
    nextDueDate: d.nextDue?.date ? pdfDate(d.nextDue.date) : NONE, nextDueAmount: d.nextDue ? pdfMoney(d.nextDue.amountPaise) : NONE,
    upiQr: d.upiQr ? 'Scan the QR below to pay the next due by UPI.' : UPI_QR_HINT,
  };
}

async function qrBlock(doc: Doc, d: PaymentReceiptData): Promise<void> {
  heading(doc, 'Pay your next due by UPI');
  if (!d.upiQr) {
    write(doc, UPI_QR_HINT, { size: 9, color: COLORS.muted });
    doc.moveDown(0.5);
    return;
  }
  const png = await QRCode.toBuffer(d.upiQr, { type: 'png', errorCorrectionLevel: 'M', margin: 1, width: 240 });
  const y = doc.y;
  doc.image(png, doc.page.margins.left, y, { width: 110 });
  write(doc, `Next due${d.nextDue?.date ? ` on ${pdfDate(d.nextDue.date)}` : ''}: ${d.nextDue ? pdfMoney(d.nextDue.amountPaise) : NONE}`,
    { size: 10, bold: true, width: 300 }, doc.page.margins.left + 130, y + 10);
  write(doc, `Scan with any UPI app. Loan ${d.loanNo}.`, { size: 9, color: COLORS.muted, width: 300 }, doc.page.margins.left + 130, y + 30);
  doc.x = doc.page.margins.left;
  doc.y = y + 120;
}

/** Renders the document; `template` is the MD's FINAL version for the MD-worded kinds (null for a fixed layout). */
export async function renderPaymentReceipt(data: PaymentReceiptData, template: TemplateVersionRow | null, opts: RenderOptions): Promise<Uint8Array> {
  const o: RenderOptions = { ...opts, draft: opts.draft || (template?.isDraft ?? false) };
  const meta = {
    title: 'Payment receipt',
    subtitle: `Loan ${data.loanNo} · Branch: ${data.branchName}`,
    footer: `${o.branding.companyName} · Receipt ${data.receiptNo}${template ? ` · template v${template.version}` : ''}`,
    createdAt: data.receivedAt,
    // Until MMGC confirms the wording (no FINAL receipt template), the placeholder note prints on every page.
    note: template && !template.isDraft ? undefined : PLACEHOLDER_WORDING.draftNote,
  };
  const doc = startDoc(o, meta);
  fields(doc, [
    ['Receipt number', data.receiptNo], ['Receipt date', pdfDate(data.receiptDate)],
    ['Customer', data.customer.name], ['Customer ID', data.customer.cid],
    ['Loan number', data.loanNo], ['Branch', data.branchName],
  ]);
  heading(doc, 'Amount received');
  write(doc, pdfMoney(data.amountPaise), { bold: true, size: 20, color: COLORS.navy }, doc.page.margins.left, doc.y);
  write(doc, amountInWords(data.amountPaise), { size: 10.5 });
  doc.moveDown(0.8);
  fields(doc, [
    ['Mode', MODE_LABEL[data.mode]], ['Reference', data.reference ?? NONE],
    ['Received by', data.receivedByName], ['Recorded at', pdfDateTime(data.receivedAt)],
  ]);
  heading(doc, 'How it was used');
  table(doc, [{ header: 'Towards', width: 300 }, { header: 'Amount', width: 140, align: 'right' }], splitRows(data), ['Total', pdfMoney(data.amountPaise)]);
  heading(doc, 'Loan after this payment');
  fields(doc, [...balanceRows(data.balanceAfter), ...(data.creditHeldPaise > 0n ? [['Your credit with us', pdfMoney(data.creditHeldPaise)] as [string, string]] : [])]);
  if (template) {
    const values = receiptValues(data, o);
    for (const b of templateBlocks(template.body)) {
      if (b.kind === 'heading') heading(doc, fill(b.text, values));
      else paragraph(doc, fill(b.text, values));
    }
  }
  await qrBlock(doc, data);
  paragraph(doc, `Received ${pdfMoney(data.amountPaise)} towards loan ${data.loanNo}.`, {}, SIGNATURE_BLOCK_HEIGHT);
  signatures(doc, [`Customer: ${data.customer.name}`, `Received by: ${data.receivedByName}`]);
  return finishDoc(doc, o, meta);
}

/** Clearly fake sample data for previews. */
export function sampleReceiptPaymentData(): PaymentReceiptData {
  return {
    kind: 'PAYMENT_RECEIPT', source: { type: 'payment', id: '00000000-0000-4000-8000-000000000003' }, branchName: 'Sample branch',
    receiptNo: 'SMP-R000001', receiptDate: '2026-12-01', receivedAt: new Date('2026-12-01T05:30:00Z'), receivedByName: 'Sample Operations',
    customer: { name: 'Sample Customer', cid: 'C000000' }, loanNo: 'SAMPLE-0001', mode: 'UPI', reference: 'UTR000000000001', amountPaise: 1_000_000n,
    split: { interestPaise: 270_000n, penalPaise: 1_440n, feesPaise: 0n, principalPaise: 728_560n, excessPaise: 0n }, excessHandling: null,
    balanceAfter: { principalPaise: 8_271_440n, interestPaise: 0n, penalPaise: 0n, totalPaise: 8_271_440n }, creditHeldPaise: 0n,
    nextDue: { date: '2027-01-01', amountPaise: 248_143n }, upiQr: null,
  };
}

/** templates.manage preview: renders unsaved wording with clearly fake sample data (always DRAFT). */
export async function previewPaymentReceipt(template: TemplateVersionRow, opts: RenderOptions): Promise<Uint8Array> {
  return renderPaymentReceipt(sampleReceiptPaymentData(), { ...template, isDraft: true }, { ...opts, draft: true });
}
