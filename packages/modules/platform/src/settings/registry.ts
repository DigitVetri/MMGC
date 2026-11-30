import { z } from 'zod';
import { parseInput } from '../errors';
import { CUSTOMER_LANGUAGES, DOCUMENT_TYPES, LOAN_TYPES, ltvBandsSchema, positivePaiseString as positivePaise } from '@mmgc/domain';

export const TEMPLATE_PLACEHOLDERS = ['name', 'staff', 'company', 'type', 'loan', 'due', 'months'] as const;

/** Every `{` must start an allowed `{placeholder}` and there must be no stray `}`. */
function hasOnlyValidPlaceholders(s: string): boolean {
  const rest = s.replace(/\{(\w+)\}/g, (all, name: string) => ((TEMPLATE_PLACEHOLDERS as readonly string[]).includes(name) ? '' : all));
  return !rest.includes('{') && !rest.includes('}');
}

const template = z
  .string()
  .trim()
  .min(10, 'The message is too short')
  .max(1000)
  .refine(hasOnlyValidPlaceholders, {
    message: 'Use only these placeholders, each written like {name}: {name} {staff} {company} {type} {loan} {due} {months}',
  });

/** Most mobile numbers any customer can have, whatever the setting says (the setting can only lower it). */
export const MAX_PHONES_HARD_CAP = 10;

function def<S extends z.ZodType>(schema: S, defaultValue: z.output<S>) {
  return { schema, default: defaultValue };
}

/** Every business rule MMGC's admin can change. Add new keys here. */
export const SETTINGS = {
  company: def(
    z.object({
      name: z.string().trim().min(1, 'Enter the short name'),
      legalName: z.string().trim().min(1, 'Enter the legal name'),
      address: z.string().trim().max(300),
      phone: z.string().trim().max(30),
      gstin: z.string().trim().max(15),
    }),
    { name: 'MMGC', legalName: 'Max O Max Gold Consulting Pvt. Ltd.', address: 'Coimbatore, Tamil Nadu', phone: '', gstin: '' },
  ),
  'ltv.bands': def(ltvBandsSchema, { safeBelowBps: 9000, watchBelowBps: 10000, highBelowBps: 12000 }),
  'approval.limits': def(
    z.object({ ohMaxPaise: positivePaise }),
    { ohMaxPaise: '20000000' }, // OH approves up to ₹2,00,000; above that the MD approves.
  ),
  'cash.limits': def(
    z.object({ receiptBlockAtPaise: positivePaise, loanCashBlockAtPaise: positivePaise }),
    // Block cash receipts of ₹2,00,000 or more; block cash loans/repayments of ₹20,000 or more.
    // Exact values must be confirmed with MMGC's chartered accountant.
    { receiptBlockAtPaise: '20000000', loanCashBlockAtPaise: '2000000' },
  ),
  'gold.purities': def(
    z
      .array(z.object({ ppt: z.number().int().min(1).max(999), label: z.string().trim().min(1).max(40) }))
      .min(1, 'Keep at least one purity')
      .refine((l) => new Set(l.map((p) => p.ppt)).size === l.length, { message: 'Each purity can appear only once' })
      .refine((l) => new Set(l.map((p) => p.label.trim().toLowerCase())).size === l.length, { message: 'Each purity needs a different name' }),
    [
      { ppt: 999, label: '999 · 24K' },
      { ppt: 916, label: '916 · 22K' },
      { ppt: 750, label: 'Ordinary' },
    ],
  ),
  'loan.series': def(
    z
      .array(
        z.object({
          concernCode: z.string().regex(/^[A-Z]{2,6}$/, 'Concern code like GRC'),
          loanType: z.enum(LOAN_TYPES),
          prefix: z.string().regex(/^[A-Z0-9 -]{0,10}$/, 'Capital letters, digits, space or dash'),
          nextNumber: z.number().int().min(1),
          padding: z.number().int().min(0).max(8),
        }),
      )
      .refine((l) => new Set(l.map((s) => `${s.concernCode}:${s.loanType}`)).size === l.length, {
        message: 'Each concern and loan type can have only one series',
      }),
    [],
  ),
  'whatsapp.templates': def(
    z.object({ reminder: template }),
    {
      reminder:
        'Dear {name}, this is {staff}{company}. Your {type} loan {loan} has ₹{due} due{months}. Please pay at the earliest. Thank you.',
    },
  ),
  'sla.hours': def(
    z.object({
      approvalOh: z.number().int().min(1).max(720),
      approvalMd: z.number().int().min(1).max(720),
      takeoverOpen: z.number().int().min(1).max(720),
      goldInTransit: z.number().int().min(1).max(72),
    }),
    { approvalOh: 24, approvalMd: 24, takeoverOpen: 48, goldInTransit: 4 },
  ),
  /** Document checklist templates per request type (Stage 2: REGISTRATION; later stages add theirs). */
  'documents.checklists': def(
    z
      .array(
        z.object({
          requestType: z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/, 'Request type like REGISTRATION'),
          label: z.string().trim().min(1).max(60),
          items: z
            .array(
              z.object({
                code: z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/, 'Item code like PAN'),
                label: z.string().trim().min(1).max(80),
                /** The document that satisfies the item when uploaded (null = paper only). */
                documentType: z.enum(DOCUMENT_TYPES).nullable(),
                required: z.boolean(),
              }),
            )
            .min(1, 'Add at least one item')
            .refine((l) => new Set(l.map((i) => i.code)).size === l.length, { message: 'Each item code can appear only once' }),
        }),
      )
      .refine((l) => new Set(l.map((c) => c.requestType)).size === l.length, { message: 'Each request type can have only one checklist' }),
    [
      {
        requestType: 'REGISTRATION',
        label: 'Registration',
        items: [
          { code: 'AADHAAR', label: 'Aadhaar', documentType: 'AADHAAR', required: true },
          { code: 'PAN', label: 'PAN card', documentType: 'PAN', required: false },
          { code: 'PHOTO', label: 'Photo', documentType: 'PHOTO', required: true },
          { code: 'PASSBOOK', label: 'Bank passbook or cancelled cheque', documentType: 'PASSBOOK', required: false },
        ],
      },
    ],
  ),
  /**
   * Stage 2 limits (decision 30 Nov: MD settings pre-filled with the values the code used before). Reveals and
   * duplicate checks are per staff member; AI reads too (each read sends a customer's document to the AI provider).
   */
  'customers.limits': def(
    z.object({
      revealsPerDay: z.number().int('Use a whole number').min(1, 'At least 1').max(200, 'At most 200'),
      dedupeChecksPerHour: z.number().int('Use a whole number').min(1, 'At least 1').max(1000, 'At most 1000'),
      phonesPerCustomer: z.number().int('Use a whole number').min(1, 'At least 1').max(MAX_PHONES_HARD_CAP, `At most ${MAX_PHONES_HARD_CAP}`),
      aiReadsPerHour: z.number().int('Use a whole number').min(1, 'At least 1').max(500, 'At most 500'),
    }),
    { revealsPerDay: 20, dedupeChecksPerHour: 60, phonesPerCustomer: 5, aiReadsPerHour: 30 },
  ),
  /** Language of messages to a new customer when none is chosen (registration and import). */
  'customers.defaultLanguage': def(z.enum(CUSTOMER_LANGUAGES, 'Pick a language'), 'ta'),
  /**
   * Lending to a customer who carries a risk flag (e.g. imported, Aadhaar not verified): BLOCK or WARN. No default
   * (null = not chosen yet): Stage 3 refuses such loans until the MD chooses (money-changing choice, no silent default).
   */
  'customers.flaggedLoanPolicy': def(z.enum(['BLOCK', 'WARN'], 'Choose Block or Warn').nullable(), null),
  /**
   * Whether the person who uploaded a document may also verify it (decision 30 Nov). null (not chosen) or false keep
   * the two-person rule; every self-verify is audited with selfVerified: true.
   */
  'documents.uploaderMayVerify': def(z.boolean('Choose yes or no').nullable(), null),
  /** Days after a commit that an import's row copies (names, phones, addresses, DOBs) are kept; issues and totals stay. */
  'imports.rowDataRetentionDays': def(z.number().int('Use a whole number').min(1, 'At least 1 day').max(3650, 'At most 3650 days'), 90),
} as const;

export type SettingKey = keyof typeof SETTINGS;
export type SettingValue<K extends SettingKey> = z.output<(typeof SETTINGS)[K]['schema']>;
export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];

export function isSettingKey(key: unknown): key is SettingKey {
  return typeof key === 'string' && Object.hasOwn(SETTINGS, key);
}

/** The one place the registry's per-key schema union is narrowed to a typed schema. */
export function settingSchema<K extends SettingKey>(key: K): z.ZodType<SettingValue<K>> {
  return SETTINGS[key].schema as unknown as z.ZodType<SettingValue<K>>;
}

export function parseSettingValue<K extends SettingKey>(key: K, value: unknown): SettingValue<K> {
  return parseInput(settingSchema(key), value);
}
