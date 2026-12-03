// Owner: 3b track D. The purchase consent form and purchase slip (MD wording). Replace the bodies, keep the signatures
// (s3b-contracts-report.md appendix). The data interface is the track's own (extend it; nothing else reads it).
import { and, desc, documentTemplateVersions, eq, staff, type DbOrTx } from '@mmgc/db';
import {
  REQUIRED_TEMPLATE_PLACEHOLDERS_3B, TEMPLATE_PLACEHOLDERS_3B, templatePlaceholders, type CustomerLanguage, type PayoutMode, type PurchaseDeductionCode,
} from '@mmgc/domain';
import { ValidationError } from '@mmgc/platform';
import { NONE, PAYOUT_MODE_LABEL, pdfDate, pdfGrams, pdfMoney, pdfPercent } from './format';
import { SIGNATURE_BLOCK_HEIGHT, finishDoc, heading, paragraph, signatures, startDoc, table, type Cell, type Column, type Doc } from './layout';
import { templateBlocks } from './render';
import { PLACEHOLDER_WORDING } from './wording';
import { amountInWords } from './words';
import type { RenderOptions, TemplateVersionRow } from './types';

/** One jewel as printed on the form (weights in mg). */
export interface PurchaseJewelLine {
  lineNo: number;
  description: string;
  category: string;
  grossMg: number;
  stoneMg: number;
  netMg: number;
  purityPpt: number;
}

/** What the renderer needs (track D fills this in; amounts bigint paise, dates YYYY-MM-DD shown as "1 Dec 2026"). */
export interface PurchaseConsentData {
  kind: 'PURCHASE_CONSENT' | 'PURCHASE_SLIP';
  /** The source row the document is for (document_jobs source). */
  source: { type: string; id: string };
  branchName: string;
  customer: { name: string; cid: string };
  purchaseRef: string;
  /** The day the figures were worked out (the purchase's quote). */
  purchaseDate: string;
  jewels: PurchaseJewelLine[];
  totalNetMg: number;
  rateDate: string;
  rates: { purityPpt: number; netMg: number; ratePaisePerGram: bigint; valuePaise: bigint }[];
  metalValuePaise: bigint;
  /** Each MD deduction line as applied (label is the plain-English name; bps null for a fixed amount). */
  deductions: { code: PurchaseDeductionCode; label: string; bps: number | null; amountPaise: bigint }[];
  deductionsPaise: bigint;
  /** The customer's loan netted off (null for fresh gold). */
  loan: { subHead: string; settlementPaise: bigint } | null;
  netPayablePaise: bigint;
  shortfallPaise: bigint;
  /** PURCHASE_SLIP only: how the net was paid. */
  payout: { mode: PayoutMode; reference: string | null } | null;
}

/** Placeholder signature captions (not MMGC's wording — printed with the DRAFT wording note until MMGC confirms them). */
const CAPTIONS = {
  PURCHASE_CONSENT: (customer: string, company: string) => [`Seller (customer): ${customer}`, `For ${company}`],
  PURCHASE_SLIP: (customer: string, company: string) => [`Received by (customer): ${customer}`, `For ${company}`],
} as const;
const wordingNote = (): string | undefined => (PLACEHOLDER_WORDING.confirmedByMmgc ? undefined : PLACEHOLDER_WORDING.draftNote);
const TITLE = { PURCHASE_CONSENT: 'Gold purchase — consent form', PURCHASE_SLIP: 'Gold purchase slip' } as const;

const ruleText = (d: PurchaseConsentData['deductions'][number]) => (d.bps === null ? 'Fixed amount' : `${pdfPercent(d.bps)} of the metal value`);

/** The text each {{placeholder}} of the kind becomes (tables on their own line are drawn as tables). */
export function purchaseTemplateValues(data: PurchaseConsentData, opts: RenderOptions): Record<string, string> {
  const { branding } = opts;
  return {
    companyName: branding.companyName,
    companyLegalName: branding.companyLegalName,
    companyAddress: branding.companyAddress,
    branchName: data.branchName,
    customerName: data.customer.name,
    customerCid: data.customer.cid,
    purchaseRef: data.purchaseRef,
    purchaseDate: pdfDate(data.purchaseDate),
    jewelTable: data.jewels.map((j) => `${j.lineNo}. ${j.description} (${j.category}), net ${pdfGrams(j.netMg)}, purity ${j.purityPpt}`).join('; '),
    totalNetWeight: pdfGrams(data.totalNetMg),
    goldRate: data.rates.map((r) => `${r.purityPpt}: ${pdfMoney(r.ratePaisePerGram)} per gram`).join('; '),
    goldRateDate: pdfDate(data.rateDate),
    metalValue: pdfMoney(data.metalValuePaise),
    deductionTable: data.deductions.map((d) => `${d.label}: ${pdfMoney(d.amountPaise)} (${ruleText(d)})`).join('; '),
    loanSettlement: data.loan ? `${pdfMoney(data.loan.settlementPaise)} (loan ${data.loan.subHead}, closed by this purchase)` : 'None',
    netPayable: pdfMoney(data.netPayablePaise),
    netPayableInWords: amountInWords(data.netPayablePaise),
    payoutMode: data.payout ? PAYOUT_MODE_LABEL[data.payout.mode] : NONE,
    payoutReference: data.payout?.reference ?? NONE,
  };
}

function jewelTable(doc: Doc, jewels: PurchaseJewelLine[]): void {
  const cols: Column[] = [
    { header: '#', width: 22, align: 'right' }, { header: 'Description', width: 150 }, { header: 'Gross', width: 62, align: 'right' },
    { header: 'Stone', width: 58, align: 'right' }, { header: 'Net', width: 62, align: 'right' }, { header: 'Purity', width: 46, align: 'right' },
  ];
  const rows: Cell[][] = jewels.map((j) => [String(j.lineNo), `${j.description}\n${j.category}`, pdfGrams(j.grossMg), pdfGrams(j.stoneMg), pdfGrams(j.netMg), String(j.purityPpt)]);
  const sum = (k: 'grossMg' | 'stoneMg' | 'netMg') => jewels.reduce((s, j) => s + j[k], 0);
  table(doc, cols, rows, ['', `Total (${jewels.length} ${jewels.length === 1 ? 'item' : 'items'})`, pdfGrams(sum('grossMg')), pdfGrams(sum('stoneMg')), pdfGrams(sum('netMg')), '']);
}

function deductionTable(doc: Doc, data: PurchaseConsentData): void {
  const cols: Column[] = [{ header: 'Deduction', width: 170 }, { header: 'Rule', width: 160 }, { header: 'Amount', width: 90, align: 'right' }];
  const rows: Cell[][] = data.deductions.map((d) => [d.label, ruleText(d), pdfMoney(d.amountPaise)]);
  table(doc, cols, rows, ['Total deductions', '', pdfMoney(data.deductionsPaise)]);
}

const TOKEN = /\{\{\s*([A-Za-z][A-Za-z0-9]*)\s*\}\}/g;
const fill = (text: string, values: Record<string, string>) => text.replace(TOKEN, (all, name: string) => values[name] ?? all);

/** Renders the document; `template` is the MD's FINAL version for the MD-worded kinds (null for a fixed layout). */
export async function renderPurchaseConsent(data: PurchaseConsentData, template: TemplateVersionRow | null, opts: RenderOptions): Promise<Uint8Array> {
  if (!template || template.kind !== data.kind) {
    throw new ValidationError(data.kind === 'PURCHASE_CONSENT'
      ? 'The MD must publish a final gold-purchase consent form first (Settings → Document templates).'
      : 'The MD must publish a final gold-purchase slip first (Settings → Document templates).');
  }
  const o: RenderOptions = { ...opts, draft: opts.draft || template.isDraft };
  const meta = {
    title: TITLE[data.kind],
    subtitle: `Purchase ${data.purchaseRef} · ${pdfDate(data.purchaseDate)} · Branch: ${data.branchName}`,
    footer: `${o.branding.companyName} · ${TITLE[data.kind]} ${data.purchaseRef} · template v${template.version}${template.isDraft ? ' (DRAFT)' : ''}`,
    createdAt: new Date(`${data.purchaseDate}T00:00:00+05:30`),
    note: wordingNote(),
  };
  const doc = startDoc(o, meta);
  const values = purchaseTemplateValues(data, o);
  const blocks = templateBlocks(template.body);
  for (const [i, b] of blocks.entries()) {
    if (b.kind === 'heading') {
      heading(doc, fill(b.text, values));
      continue;
    }
    const only = /^\{\{\s*([A-Za-z]+)\s*\}\}$/.exec(b.text.trim())?.[1];
    if (only === 'jewelTable') jewelTable(doc, data.jewels);
    else if (only === 'deductionTable') deductionTable(doc, data);
    else paragraph(doc, fill(b.text, values), {}, i === blocks.length - 1 ? SIGNATURE_BLOCK_HEIGHT : 0);
  }
  signatures(doc, CAPTIONS[data.kind](data.customer.name, o.branding.companyLegalName));
  return finishDoc(doc, o, meta);
}

/** Clearly fake data for previews and tests (20 g of 916 at ₹7,200 a gram, three deductions, a loan of ₹51,600 netted). */
export const PURCHASE_SAMPLE_DATA: Omit<PurchaseConsentData, 'kind' | 'source'> = {
  branchName: 'SAMPLE BRANCH',
  customer: { name: 'SAMPLE CUSTOMER', cid: 'CID000000' },
  purchaseRef: 'PUR000123',
  purchaseDate: '2026-12-01',
  jewels: [
    { lineNo: 1, description: 'Chain', category: 'CHAIN', grossMg: 12_500, stoneMg: 500, netMg: 12_000, purityPpt: 916 },
    { lineNo: 2, description: 'Ring', category: 'RING', grossMg: 8_000, stoneMg: 0, netMg: 8_000, purityPpt: 916 },
  ],
  totalNetMg: 20_000,
  rateDate: '2026-12-01',
  rates: [{ purityPpt: 916, netMg: 20_000, ratePaisePerGram: 720_000n, valuePaise: 14_400_000n }],
  metalValuePaise: 14_400_000n,
  deductions: [
    { code: 'STONE_WEIGHT', label: 'Stone / non-gold weight', bps: 0, amountPaise: 0n },
    { code: 'PURITY_ADJUSTMENT', label: 'Purity adjustment', bps: 100, amountPaise: 144_000n },
    { code: 'MELTING_LOSS', label: 'Melting loss', bps: 200, amountPaise: 288_000n },
    { code: 'TESTING_CHARGE', label: 'Testing charge', bps: null, amountPaise: 10_000n },
  ],
  deductionsPaise: 442_000n,
  loan: { subHead: 'GRC0001', settlementPaise: 5_160_000n },
  netPayablePaise: 8_798_000n,
  shortfallPaise: 0n,
  payout: null,
};

/** templates.manage preview: renders unsaved wording with clearly fake sample data (always DRAFT). */
export async function previewPurchaseConsent(template: TemplateVersionRow, opts: RenderOptions): Promise<Uint8Array> {
  const kind = template.kind === 'PURCHASE_SLIP' ? 'PURCHASE_SLIP' : 'PURCHASE_CONSENT';
  const data: PurchaseConsentData = {
    ...PURCHASE_SAMPLE_DATA, kind, source: { type: 'gold_purchase', id: '00000000-0000-0000-0000-000000000000' },
    payout: kind === 'PURCHASE_SLIP' ? { mode: 'CASH', reference: null } : null,
  };
  return renderPurchaseConsent(data, { ...template, kind }, { ...opts, draft: true });
}

/**
 * The version a purchase document uses (decision Q4 applied to the consent form, D brief): the latest FINAL version in the
 * customer's language, else the latest FINAL in English — never a draft; a version without the kind's required
 * placeholders is never used. Null when there is none (the purchase is refused with the plain message).
 */
export async function finalPurchaseTemplate(
  db: DbOrTx, kind: 'PURCHASE_CONSENT' | 'PURCHASE_SLIP', language: CustomerLanguage,
): Promise<TemplateVersionRow | null> {
  for (const lang of language === 'en' ? (['en'] as const) : ([language, 'en'] as const)) {
    const [row] = await db
      .select({
        id: documentTemplateVersions.id, kind: documentTemplateVersions.kind, language: documentTemplateVersions.language,
        version: documentTemplateVersions.version, body: documentTemplateVersions.body, isDraft: documentTemplateVersions.isDraft,
        note: documentTemplateVersions.note, createdByName: staff.name, createdAt: documentTemplateVersions.createdAt,
      })
      .from(documentTemplateVersions)
      .leftJoin(staff, eq(staff.id, documentTemplateVersions.createdBy))
      .where(and(eq(documentTemplateVersions.kind, kind), eq(documentTemplateVersions.language, lang), eq(documentTemplateVersions.isDraft, false)))
      .orderBy(desc(documentTemplateVersions.version))
      .limit(1);
    if (row) {
      const used = templatePlaceholders(row.body);
      const allowed: readonly string[] = TEMPLATE_PLACEHOLDERS_3B[kind];
      const complete = REQUIRED_TEMPLATE_PLACEHOLDERS_3B[kind].every((p) => used.includes(p)) && used.every((p) => allowed.includes(p));
      return complete ? row : null;
    }
  }
  return null;
}

/** The plain message when finalPurchaseTemplate returns null. */
export const NO_FINAL_PURCHASE_TEMPLATE_MESSAGE = {
  PURCHASE_CONSENT: 'The MD must publish a final gold-purchase consent form first (Settings → Document templates), with the jewels, weight, rate, deductions and net payable.',
  PURCHASE_SLIP: 'The MD must publish a final gold-purchase slip first (Settings → Document templates).',
} as const;
