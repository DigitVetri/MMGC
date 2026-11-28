import { z } from 'zod';
import { parseInput } from '../errors';
import { DOCUMENT_TYPES, LOAN_TYPES, ltvBandsSchema, positivePaiseString as positivePaise } from '@mmgc/domain';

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
      // Stage 3a chain steps (approval chain steps name these keys as `slaKey`). Defaulted so older saved values read;
      // placeholders until MMGC sets them.
      appraisalCheck: z.number().int().min(1).max(720).default(4),
      payoutPrepare: z.number().int().min(1).max(720).default(4),
      payoutCheck: z.number().int().min(1).max(720).default(2),
    }),
    { approvalOh: 24, approvalMd: 24, takeoverOpen: 48, goldInTransit: 4, appraisalCheck: 4, payoutPrepare: 4, payoutCheck: 2 },
  ),
  /**
   * Stage 3a SLA escalation ladder: when a step passes its deadline the assignee is reminded; this many hours after the
   * deadline it goes to the department head, then to the OH. Placeholders until MMGC sets them.
   */
  'workflow.escalation': def(
    z
      .object({
        departmentHeadAfterHours: z.number().int().min(0).max(168),
        ohAfterHours: z.number().int().min(0).max(168),
      })
      .refine((v) => v.ohAfterHours >= v.departmentHeadAfterHours, { message: 'Escalate to the OH after the department head', path: ['ohAfterHours'] }),
    { departmentHeadAfterHours: 2, ohAfterHours: 4 },
  ),
  /** Stage 3a: jewel categories offered on the appraisal screen (jewels.category stores the code). */
  'appraisal.jewelCategories': def(
    z
      .array(z.object({ code: z.string().regex(/^[A-Z][A-Z0-9_]{1,29}$/, 'Code like CHAIN'), label: z.string().trim().min(1).max(40) }))
      .min(1, 'Keep at least one category')
      .refine((l) => new Set(l.map((c) => c.code)).size === l.length, { message: 'Each category code can appear only once' }),
    [
      { code: 'CHAIN', label: 'Chain' },
      { code: 'NECKLACE', label: 'Necklace' },
      { code: 'BANGLE', label: 'Bangle' },
      { code: 'BRACELET', label: 'Bracelet' },
      { code: 'RING', label: 'Ring' },
      { code: 'EARRING', label: 'Earring' },
      { code: 'PENDANT', label: 'Pendant' },
      { code: 'ANKLET', label: 'Anklet' },
      { code: 'COIN', label: 'Coin' },
      { code: 'OTHER', label: 'Other' },
    ],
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
