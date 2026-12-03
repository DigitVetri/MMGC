// Stage 5 · B — the customer's acknowledgement of payment (DV 5.090): MMGC paid the customer's lender(s). MD wording
// (TAKEOVER_ACK, FINAL template in the customer's language required); the figures are always printed in full.
import { NONE, pdfDate, pdfMoney } from './format';
import { SIGNATURE_BLOCK_HEIGHT, finishDoc, heading, paragraph, signatures, startDoc, table } from './layout';
import { templateBlocks } from './render';
import { PLACEHOLDER_WORDING } from './wording';
import { amountInWords } from './words';
import type { RenderOptions, TemplateVersionRow } from './types';

export interface TakeoverAckData {
  branchName: string;
  customer: { name: string; cid: string };
  takeoverRef: string;
  /** The day of the last lender payment (YYYY-MM-DD). */
  paymentDate: string;
  lenders: { lender: string; loanNo: string; amountPaise: bigint; mode: string; reference: string | null; paidOn: string }[];
  totalPaise: bigint;
}

export const NO_FINAL_TAKEOVER_ACK_MESSAGE = 'The takeover acknowledgement has no approved wording yet. An MD must approve its template (FINAL) in Settings → Document templates.';

const TOKEN = /\{\{\s*([A-Za-z][A-Za-z0-9]*)\s*\}\}/g;
const fill = (text: string, values: Record<string, string>) => text.replace(TOKEN, (all, name: string) => values[name] ?? all);

export function takeoverAckValues(data: TakeoverAckData, opts: RenderOptions): Record<string, string> {
  const { branding } = opts;
  return {
    companyName: branding.companyName, companyLegalName: branding.companyLegalName, companyAddress: branding.companyAddress, branchName: data.branchName,
    customerName: data.customer.name, customerCid: data.customer.cid, takeoverRef: data.takeoverRef, paymentDate: pdfDate(data.paymentDate),
    lenderTable: data.lenders.map((l) => `${l.lender} (loan ${l.loanNo}): ${pdfMoney(l.amountPaise)} on ${pdfDate(l.paidOn)}`).join('; '),
    amountPaid: pdfMoney(data.totalPaise), amountPaidInWords: amountInWords(data.totalPaise),
  };
}

export async function renderTakeoverAck(data: TakeoverAckData, template: TemplateVersionRow | null, opts: RenderOptions): Promise<Uint8Array> {
  if (!template || template.kind !== 'TAKEOVER_ACK') throw new Error(NO_FINAL_TAKEOVER_ACK_MESSAGE);
  const o: RenderOptions = { ...opts, draft: opts.draft || template.isDraft };
  const meta = {
    title: 'Takeover — acknowledgement of payment',
    subtitle: `Takeover ${data.takeoverRef} · ${pdfDate(data.paymentDate)} · Branch: ${data.branchName}`,
    footer: `${o.branding.companyName} · Takeover ${data.takeoverRef} · template v${template.version}${template.isDraft ? ' (DRAFT)' : ''}`,
    createdAt: new Date(`${data.paymentDate}T00:00:00+05:30`),
    note: PLACEHOLDER_WORDING.confirmedByMmgc ? undefined : PLACEHOLDER_WORDING.draftNote,
  };
  const doc = startDoc(o, meta);
  const values = takeoverAckValues(data, o);
  const lenderRows = () => table(doc, [
    { header: 'Lender', width: 3 }, { header: 'Loan no.', width: 2 }, { header: 'Paid on', width: 2 }, { header: 'Mode / reference', width: 3 }, { header: 'Amount', width: 2, align: 'right' },
  ], data.lenders.map((l) => [l.lender, l.loanNo, pdfDate(l.paidOn), `${l.mode}${l.reference ? ` · ${l.reference}` : ''}`, pdfMoney(l.amountPaise)]));
  let tableDrawn = false;
  for (const b of templateBlocks(template.body)) {
    if (b.kind === 'heading') { heading(doc, fill(b.text, values)); continue; }
    const only = /^\{\{\s*([A-Za-z]+)\s*\}\}$/.exec(b.text.trim())?.[1];
    if (only === 'lenderTable') { lenderRows(); tableDrawn = true; } else paragraph(doc, fill(b.text, values));
  }
  if (!tableDrawn) { heading(doc, 'Paid to the lenders'); lenderRows(); }
  paragraph(doc, `Total paid: ${pdfMoney(data.totalPaise)} (${amountInWords(data.totalPaise) || NONE})`, {}, SIGNATURE_BLOCK_HEIGHT);
  signatures(doc, [`Customer: ${data.customer.name}`, `For ${o.branding.companyLegalName}`]);
  return finishDoc(doc, o, meta);
}
