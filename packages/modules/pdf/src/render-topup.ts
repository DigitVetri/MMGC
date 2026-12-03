// Owner: 3b track B. The top-up agreement addendum (from a FINAL TOPUP_ADDENDUM template — refused without one, as Q4). Replace the bodies, keep the signatures
// (s3b-contracts-report.md appendix). The data interface is the track's own (extend it; nothing else reads it).
import { and, desc, documentTemplateVersions, eq, staff, type DbOrTx } from '@mmgc/db';
import type { CustomerLanguage, SchemeConfigV2 } from '@mmgc/domain';
import { NONE, pdfDate, pdfMoney } from './format';
import { SIGNATURE_BLOCK_HEIGHT, bullets, fields, finishDoc, heading, paragraph, signatures, startDoc } from './layout';
import { templateBlocks } from './render';
import { SAMPLE_TERMS } from './sample';
import { schemeTermsLines, tenureEndDate } from './terms';
import { PLACEHOLDER_WORDING } from './wording';
import { amountInWords } from './words';
import type { RenderOptions, TemplateVersionRow } from './types';

/** What the renderer needs (track B fills this in; amounts bigint paise, dates YYYY-MM-DD shown as "1 Dec 2026"). */
export interface TopUpAddendumData {
  kind: 'TOPUP_ADDENDUM';
  /** The source row the document is for (document_jobs source). */
  source: { type: string; id: string };
  branchName: string;
  customer: { name: string; cid: string };
  loan: {
    subHead: string;
    schemeName: string;
    /** The loan's pinned scheme version: {{schemeTerms}} states every money rule. */
    terms: SchemeConfigV2;
    /** YYYY-MM-DD the loan started (its disbursal / renewal date) — for the tenure end in the terms. */
    loanDate: string;
  };
  /** YYYY-MM-DD of the TOP_UP event. */
  topUpDate: string;
  topUpPaise: bigint;
  /** Provisional answer 1.3: the interest and penal due taken from the top-up. */
  interestDeductedPaise: bigint;
  penalDeductedPaise: bigint;
  netPayoutPaise: bigint;
  principalBeforePaise: bigint;
  principalAfterPaise: bigint;
  goldRateDate: string;
  /** 3a eligibility of the gold at that rate under the loan's scheme. */
  eligiblePaise: bigint;
  /** servicing.topUp as copied into the event (stated in plain words). */
  rules: { tenure: 'KEEP_MATURITY' | 'RESTART_FROM_TOPUP'; minimumDaysOnTopUp: 'APPLY' | 'NOT_APPLY' };
}

/** Decision Q4 pattern: a top-up is never paid out without a FINAL addendum wording. */
export const NO_FINAL_TOPUP_ADDENDUM_MESSAGE =
  'The MD must publish a final top-up addendum (Settings → Document templates) before a top-up can be raised or paid out.';

/**
 * The addendum version a top-up uses: the latest FINAL TOPUP_ADDENDUM in the customer's language, else in English, else
 * null (refused — NO_FINAL_TOPUP_ADDENDUM_MESSAGE). An MD's DRAFT never applies to a real top-up.
 */
export async function topUpAddendumTemplate(db: DbOrTx, language: string): Promise<TemplateVersionRow | null> {
  const langs = language === 'en' ? ['en'] : [language, 'en'];
  for (const lang of langs) {
    const [row] = await db.select({
      id: documentTemplateVersions.id, kind: documentTemplateVersions.kind, language: documentTemplateVersions.language,
      version: documentTemplateVersions.version, body: documentTemplateVersions.body, isDraft: documentTemplateVersions.isDraft,
      note: documentTemplateVersions.note, createdByName: staff.name, createdAt: documentTemplateVersions.createdAt,
    }).from(documentTemplateVersions).leftJoin(staff, eq(staff.id, documentTemplateVersions.createdBy))
      .where(and(eq(documentTemplateVersions.kind, 'TOPUP_ADDENDUM'), eq(documentTemplateVersions.language, lang as CustomerLanguage), eq(documentTemplateVersions.isDraft, false)))
      .orderBy(desc(documentTemplateVersions.version)).limit(1);
    if (row) return { ...row, language: row.language as CustomerLanguage };
  }
  return null;
}

const RULE_WORDS = {
  KEEP_MATURITY: 'The loan keeps its maturity date.',
  RESTART_FROM_TOPUP: 'The loan’s tenure starts again from the top-up date.',
  APPLY: 'The minimum days apply to the top-up amount from the top-up date.',
  NOT_APPLY: 'The minimum days do not apply to the top-up amount.',
} as const;

const TOKEN = /\{\{\s*([A-Za-z][A-Za-z0-9]*)\s*\}\}/g;
const fill = (text: string, values: Record<string, string>) => text.replace(TOKEN, (all, name: string) => values[name] ?? all);

const termsOf = (data: TopUpAddendumData) => schemeTermsLines(data.loan.terms, { tenureEndDate: tenureEndDate(data.loan.loanDate, data.loan.terms) });

/** The text each {{placeholder}} of the addendum becomes (TEMPLATE_PLACEHOLDERS_3B.TOPUP_ADDENDUM). */
export function topUpAddendumValues(data: TopUpAddendumData, opts: RenderOptions): Record<string, string> {
  const { branding } = opts;
  return {
    companyName: branding.companyName, companyLegalName: branding.companyLegalName, companyAddress: branding.companyAddress, branchName: data.branchName,
    customerName: data.customer.name, customerCid: data.customer.cid, loanNo: data.loan.subHead, topUpDate: pdfDate(data.topUpDate),
    topUpAmount: pdfMoney(data.topUpPaise), topUpAmountInWords: amountInWords(data.topUpPaise),
    // M2 m-B5: the interest alone (penal has its own placeholder); the net paid to the customer too.
    interestDeducted: pdfMoney(data.interestDeductedPaise), penalDeducted: pdfMoney(data.penalDeductedPaise),
    netPayout: pdfMoney(data.netPayoutPaise), netPayoutInWords: amountInWords(data.netPayoutPaise),
    principalBefore: pdfMoney(data.principalBeforePaise), principalAfter: pdfMoney(data.principalAfterPaise),
    goldRateDate: pdfDate(data.goldRateDate), eligibleAmount: pdfMoney(data.eligiblePaise), schemeTerms: termsOf(data).join(' '),
  };
}

/** Renders the document; `template` is the MD's FINAL version for the MD-worded kinds (null for a fixed layout). */
export async function renderTopUpAddendum(data: TopUpAddendumData, template: TemplateVersionRow | null, opts: RenderOptions): Promise<Uint8Array> {
  if (!template || template.kind !== 'TOPUP_ADDENDUM') throw new Error(NO_FINAL_TOPUP_ADDENDUM_MESSAGE);
  const o: RenderOptions = { ...opts, draft: opts.draft || template.isDraft };
  const meta = {
    title: 'Top-up addendum',
    subtitle: `Loan ${data.loan.subHead} · ${pdfDate(data.topUpDate)} · Branch: ${data.branchName}`,
    footer: `${o.branding.companyName} · Top-up addendum ${data.loan.subHead} · template v${template.version}${template.isDraft ? ' (DRAFT)' : ''}`,
    createdAt: new Date(`${data.topUpDate}T00:00:00+05:30`),
    note: PLACEHOLDER_WORDING.confirmedByMmgc ? undefined : PLACEHOLDER_WORDING.draftNote,
  };
  const doc = startDoc(o, meta);
  const values = topUpAddendumValues(data, o);
  for (const b of templateBlocks(template.body)) {
    if (b.kind === 'heading') {
      heading(doc, fill(b.text, values));
      continue;
    }
    const only = /^\{\{\s*([A-Za-z]+)\s*\}\}$/.exec(b.text.trim())?.[1];
    if (only === 'schemeTerms') bullets(doc, termsOf(data));
    else paragraph(doc, fill(b.text, values));
  }
  // The figures are always printed in full (explain every number), whatever the MD's wording says.
  heading(doc, 'Top-up figures');
  fields(doc, [
    ['Loan number', data.loan.subHead], ['Top-up date', pdfDate(data.topUpDate)],
    ['Top-up amount', pdfMoney(data.topUpPaise)], ['Interest taken from it', pdfMoney(data.interestDeductedPaise)],
    ['Penal taken from it', pdfMoney(data.penalDeductedPaise)], ['Paid to the customer', pdfMoney(data.netPayoutPaise)],
    ['Principal before', pdfMoney(data.principalBeforePaise)], ['Principal after', pdfMoney(data.principalAfterPaise)],
    ['Gold rate date', pdfDate(data.goldRateDate)], ['Eligible on this gold', pdfMoney(data.eligiblePaise)],
    ['Scheme', data.loan.schemeName || NONE], ['Customer', `${data.customer.name} · ${data.customer.cid}`],
  ]);
  paragraph(doc, `${RULE_WORDS[data.rules.tenure]} ${RULE_WORDS[data.rules.minimumDaysOnTopUp]}`, {}, SIGNATURE_BLOCK_HEIGHT);
  signatures(doc, PLACEHOLDER_WORDING.signatures.agreement(data.customer.name, o.branding.companyLegalName));
  return finishDoc(doc, o, meta);
}

/** Clearly fake sample data for the template preview (never a real person). */
export function sampleTopUpAddendumData(): TopUpAddendumData {
  return {
    kind: 'TOPUP_ADDENDUM', source: { type: 'loan_event', id: '00000000-0000-0000-0000-000000000000' }, branchName: 'Sample branch',
    customer: { name: 'Sample Customer', cid: 'C000000' },
    loan: { subHead: 'SAMPLE-0001', schemeName: 'Sample gold scheme', terms: SAMPLE_TERMS, loanDate: '2026-11-28' },
    topUpDate: '2026-12-28', topUpPaise: 2_000_000n, interestDeductedPaise: 810_000n, penalDeductedPaise: 0n, netPayoutPaise: 1_190_000n,
    principalBeforePaise: 27_000_000n, principalAfterPaise: 29_000_000n, goldRateDate: '2026-12-28', eligiblePaise: 30_000_000n,
    rules: { tenure: 'KEEP_MATURITY', minimumDaysOnTopUp: 'NOT_APPLY' },
  };
}

/** templates.manage preview: renders unsaved wording with clearly fake sample data (always DRAFT). */
export async function previewTopUpAddendum(template: TemplateVersionRow, opts: RenderOptions): Promise<Uint8Array> {
  return renderTopUpAddendum(sampleTopUpAddendumData(), { ...template, isDraft: true }, { ...opts, draft: true });
}
