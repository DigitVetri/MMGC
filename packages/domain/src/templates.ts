import { z } from 'zod';

/** Generated PDF kinds (spec §2.7). Each has versioned, append-only templates in document_template_versions. */
export const TEMPLATE_KINDS = ['LOAN_AGREEMENT', 'APPRAISAL_SLIP', 'PAYOUT_RECEIPT'] as const;
export type TemplateKind = (typeof TEMPLATE_KINDS)[number];

export const TEMPLATE_LANGUAGES = ['en', 'ta'] as const;
export type TemplateLanguage = (typeof TEMPLATE_LANGUAGES)[number];

/**
 * Placeholders a template body may use, written {{name}}. The renderer (track E) fills them from AgreementData /
 * AppraisalSlipData / ReceiptData; `jewelTable` expands to the jewel table; `schemeTerms` expands to every money rule of
 * the pinned scheme version (AgreementData.loan.terms — rate and period, daily conversion, month counting, minimum days,
 * grace, penal rate / basis / start / from, part months, due cycle, rounding mode / tie-break / granularity, allocation
 * order, tenure, max LTV) in plain words, so the agreement states every rule the loan is charged by.
 */
export const TEMPLATE_PLACEHOLDERS_3A = [
  'companyName', 'companyLegalName', 'companyAddress', 'branchName',
  'customerName', 'customerCid', 'customerAddress',
  'loanNo', 'loanDate', 'principal', 'principalInWords', 'schemeName', 'interestRate', 'tenure', 'tenureEndDate', 'schemeTerms',
  'totalNetWeight', 'metalValue', 'goldRateDate', 'jewelTable',
  'payoutMode', 'payoutReference',
] as const;
export type TemplatePlaceholder = (typeof TEMPLATE_PLACEHOLDERS_3A)[number];

const TOKEN = /\{\{\s*([A-Za-z][A-Za-z0-9]*)\s*\}\}/g;

/** Placeholder names used in a body, in order of first use. */
export function templatePlaceholders(body: string): string[] {
  const out: string[] = [];
  for (const m of body.matchAll(TOKEN)) if (!out.includes(m[1]!)) out.push(m[1]!);
  return out;
}

/** True when every {{…}} is a known placeholder and there are no stray braces. */
export function hasOnlyKnownPlaceholders(body: string): boolean {
  const rest = body.replace(TOKEN, (all, name: string) => ((TEMPLATE_PLACEHOLDERS_3A as readonly string[]).includes(name) ? '' : all));
  return !rest.includes('{{') && !rest.includes('}}');
}

/**
 * document_template_versions.body: plain text; a line starting with "## " is a heading; blank lines separate
 * paragraphs; {{placeholder}} tokens are filled at render time.
 */
export const templateBodySchema = z
  .string()
  .trim()
  .min(20, 'The template is too short')
  .max(50_000, 'The template is too long')
  .refine(hasOnlyKnownPlaceholders, 'Use only the listed placeholders, each written like {{customerName}}');
