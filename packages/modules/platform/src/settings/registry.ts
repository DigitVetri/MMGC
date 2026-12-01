import { z } from 'zod';
import { parseInput } from '../errors';
import {
  BEST_FIT_RULES, CUSTOMER_LANGUAGES, DEPARTMENTS, DOCUMENT_TYPES, LOAN_TYPES, ROLES, auditSettingSchema, counterToLockerSettingSchema,
  handoverAlertSettingSchema, insuranceCheckSettingSchema, ltvBandsSchema, openingLotsSettingSchema, positivePaiseString as positivePaise,
  runnerLocationSettingSchema, syncConflictSettingSchema, transitAlertSettingSchema, unfreezeSettingSchema, weightToleranceSettingSchema,
  backdateSettingSchema, dailyReportTimeSettingSchema, insuranceReminderDaysSettingSchema, interestRecognitionSettingSchema, overpaymentSettingSchema,
  partReleaseInterestClearingSettingSchema, partReleaseSettingSchema, purchaseDeductionAccountingSettingSchema, purchaseDeductionsSettingSchema,
  purchaseShortfallSettingSchema, renewalNumberingSettingSchema, renewalOfferDaysSettingSchema, renewalSchemeSettingSchema,
  renewalUnpaidInterestSettingSchema, topUpInterestClearingSettingSchema, topUpListMinSettingSchema, topUpSettingSchema, upiVpaSettingSchema,
} from '@mmgc/domain';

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
  return { schema, default: defaultValue, required: false as const, notSetMessage: undefined };
}

/**
 * A business rule MMGC must choose (policy: a money-changing choice the PDF does not state has no default). It reads
 * as null until an MD saves it; services read it with getRequiredSetting (SettingNotSetError while unset) and the
 * screen that depends on it shows "an MD must choose … in Settings" instead of guessing. Null can never be saved.
 */
function required<S extends z.ZodType>(schema: S, notSetMessage?: string) {
  return { schema, default: null, required: true as const, notSetMessage };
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
  /**
   * The OH approves loan requests up to ohMaxPaise; above it the MD approves. Required, no default (Stage 3a
   * integration: the Stage 1 ₹2,00,000 was an assumed MMGC number) — raising a request is refused until an MD sets it.
   */
  'approval.limits': required(
    z.object({ ohMaxPaise: positivePaise }),
    'An MD must set the OH approval limit in Settings before loan requests can be raised.',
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
      /**
       * NO LONGER READ — replaced by custody.transitAlert, Stage 4 (plan §9 conflict 4: the 4 h here was a Stage 1 assumed
       * default). Kept in the schema so saved values still read; the settings screen hides it (HIDDEN_SLA_FIELDS).
       */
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
        /** Level 1 (remind the assignee): hours after sla_due_at. Defaulted so older saved values still read. */
        personAfterHours: z.number().int().min(0).max(168).default(0),
        /** Level 2 (the department head of the assignee role's department, via org.roleDepartments): hours after sla_due_at. */
        departmentHeadAfterHours: z.number().int().min(0).max(168),
        /** Level 3 (the OH of the branch): hours after sla_due_at. */
        ohAfterHours: z.number().int().min(0).max(168),
      })
      .refine((v) => v.departmentHeadAfterHours >= v.personAfterHours, { message: 'Escalate to the department head after the reminder', path: ['departmentHeadAfterHours'] })
      .refine((v) => v.ohAfterHours >= v.departmentHeadAfterHours, { message: 'Escalate to the OH after the department head', path: ['ohAfterHours'] }),
    { personAfterHours: 0, departmentHeadAfterHours: 2, ohAfterHours: 4 },
  ),
  /**
   * Stage 3a: which department each role belongs to, for escalation level 2 (the department head). Required, no
   * default: until an MD sets it, escalation reminds (level 1) and goes to the OH (level 3) but cannot reach a
   * department head (escalateOverdue raises `workflow.escalationBlocked` for MDs instead of guessing).
   */
  'org.roleDepartments': required(
    z.partialRecord(z.enum(ROLES), z.enum(DEPARTMENTS)).refine((m) => Object.keys(m).length > 0, { message: 'Give at least one role its department' }),
  ),
  /**
   * Stage 3a: how the recommended scheme is chosen on a completed appraisal (BEST_FIT_RULES). Required, no default —
   * until an MD sets it, appraisals store no recommendation and the journey shows none.
   */
  'appraisal.bestFitRule': required(z.enum(BEST_FIT_RULES, 'Choose how the recommended scheme is picked')),
  /**
   * Stage 3a: the oldest gold rate a loan may be booked on, in days before the booking date (0 = the booking day's
   * rate only). Required, no default — booking refuses until an MD sets it.
   */
  'appraisal.maxRateAgeDays': required(z.number().int('Enter whole days').min(0, 'Enter 0 or more days').max(365, 'At most 365 days')),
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
  'customers.flaggedLoanPolicy': required(z.enum(['BLOCK', 'WARN'], 'Choose Block or Warn')),
  /**
   * Whether the person who uploaded a document may also verify it (decision 30 Nov). null (not chosen) or false keep
   * the two-person rule; every self-verify is audited with selfVerified: true.
   */
  'documents.uploaderMayVerify': required(z.boolean('Choose yes or no')),
  /** Days after a commit that an import's row copies (names, phones, addresses, DOBs) are kept; issues and totals stay. */
  'imports.rowDataRetentionDays': def(z.number().int('Use a whole number').min(1, 'At least 1 day').max(3650, 'At most 3650 days'), 90),
  // ---- Stage 4 (gold custody), plan §3.6 / s4-open-questions.md. Every one is an MD choice with NO default. ----
  /**
   * Q1: how far (mg) a re-weighed lot may differ from its reference before it freezes. Required — but while unset the
   * custody kernel uses 0 mg (decision 28 Nov 2026, confirmed by the product owner 1 Dec: any difference freezes and
   * hand-overs keep working), with a banner on the hand-over screens. Read only through custodySettings().
   */
  'custody.weightToleranceMg': required(weightToleranceSettingSchema, 'An MD must set the weight tolerance in Settings. Until then any difference freezes the lot.'),
  /** Q3: remind the receiver, then tell the OH, about a hand-over not yet received. Unset: items show their age, no escalation. */
  'custody.handoverAlert': required(handoverAlertSettingSchema, 'An MD must set when unreceived hand-overs are escalated in Settings.'),
  /** Q5: how long gold may stay at the counter after booking. Unset: no overdue alert. */
  'custody.counterToLocker': required(counterToLockerSettingSchema, 'An MD must set when gold at the counter is overdue for the locker in Settings.'),
  /** Q7 (b, c): exclude staff involved in the hand-over; allow a reference correction. Unset: unfreezing is refused. */
  'custody.unfreeze': required(unfreezeSettingSchema, 'An MD must set the unfreeze rules in Settings before a lot can be unfrozen.'),
  /** Q11 / Q12: surprise audit frequency, sample, start window, hours to complete, second person's roles. Unset: no audits. */
  'custody.audit': required(auditSettingSchema, 'An MD must set the surprise audit rules in Settings before audits are scheduled.'),
  /** Q14 follow-up: an opening weighing that differs from the GOLD MASTERSHEET. Unset: opening registration is refused. */
  'custody.openingLots': required(openingLotsSettingSchema, 'An MD must choose what happens when an opening weighing differs from the sheet, in Settings.'),
  /** Q4: tell the OH, then the MDs, about gold on the road too long (replaces sla.hours.goldInTransit). Unset: no alert. */
  'custody.transitAlert': required(transitAlertSettingSchema, 'An MD must set when gold in transit is escalated in Settings.'),
  /** Q10: a runner leg without a location. Unset: runner legs are refused. */
  'custody.runnerLocation': required(runnerLocationSettingSchema, 'An MD must choose what happens when a runner\'s phone has no location, in Settings.'),
  /** Q8: freeze the lot on an offline sync conflict. Unset: the conflict is recorded, the OH told, and the lot frozen (fail closed). */
  'custody.syncConflict': required(syncConflictSettingSchema, 'An MD must choose whether a sync conflict freezes the lot, in Settings. Until then it does.'),
  /** Q13: how held gold is valued against the cover, the expiry warning, an optional early warning. Unset: SETTING_NOT_SET + MD item. */
  'insurance.check': required(insuranceCheckSettingSchema, 'An MD must set how the insurance check values the gold, in Settings.'),
  // ---- Stage 3b (servicing, purchase, EMI, policies), plan §2 "Settings" + MMGC answers of 1 Dec 2026. Every money rule is
  // required with NO default; an answered rule is saved by the seed / bootstrap configuration (seedMmgcAnswers), never here.
  /** A-2 / answer 1.2 (customer chooses credit or refund; bootstrap saves CUSTOMER_CHOOSES_CREDIT_OR_REFUND). */
  'payments.overpayment': required(overpaymentSettingSchema, 'An MD must choose what happens to an amount paid above what is owed, in Settings, before payments can be taken.'),
  /** A-4 (TBC): how many days back a payment may be dated, with the OH's approval. */
  'payments.backdate': required(backdateSettingSchema, 'An MD must set how many days back a payment may be dated, in Settings.'),
  /** A-10 (TBC): MMGC's UPI id for the receipt QR. Unset: the QR is left off with a note (payments still work). */
  'payments.upiVpa': required(upiVpaSettingSchema, 'An MD must enter MMGC\'s UPI id in Settings to print the UPI QR on receipts.'),
  /** B-1 / answer 1.3 (interest may be taken from the new amount: bootstrap saves DEDUCT_FROM_TOPUP). */
  'servicing.interestClearing.topUp': required(topUpInterestClearingSettingSchema, 'An MD must choose what happens to unpaid interest at a top-up, in Settings.'),
  /** C-2 (TBC: 1.3 refers part release to 1.4, which does not say). */
  'servicing.interestClearing.partRelease': required(partReleaseInterestClearingSettingSchema, 'An MD must choose what happens to unpaid interest at a part release, in Settings.'),
  /** C-3 / answer 1.4 (remaining gold within the scheme's max LTV via 3a eligibility: REMAINING_ELIGIBLE_COVERS_OUTSTANDING). */
  'servicing.partRelease': required(partReleaseSettingSchema, 'An MD must choose how the part-release payment is worked out, in Settings.'),
  /** B-2 (TBC): a top-up keeps or restarts the tenure; minimum days on the topped-up amount. */
  'servicing.topUp': required(topUpSettingSchema, 'An MD must set the top-up tenure and minimum-days rules in Settings.'),
  /** B-4 / answer 1.5 (MUST_PAY). */
  'servicing.renewal.unpaidInterest': required(renewalUnpaidInterestSettingSchema, 'An MD must choose what happens to unpaid interest at renewal, in Settings.'),
  /** B-5 / answer 1.6 (NEW_SUB_HEAD, linked to the old loan). */
  'servicing.renewal.numbering': required(renewalNumberingSettingSchema, 'An MD must choose how a renewed loan is numbered, in Settings.'),
  /** B-6 (TBC): which schemes a renewal may use. */
  'servicing.renewal.scheme': required(renewalSchemeSettingSchema, 'An MD must choose which schemes a renewal may use, in Settings.'),
  /** D-2 / answer 1.7: the four deduction types are fixed; every amount is TBC (required, each % or fixed). */
  'purchase.deductions': required(purchaseDeductionsSettingSchema, 'An MD must set each gold-purchase deduction (a percentage or a fixed amount) in Settings.'),
  /** D-4 (TBC): the loan owed is more than the gold's net value. */
  'purchase.shortfall': required(purchaseShortfallSettingSchema, 'An MD must choose what happens when a loan is more than the gold is worth, in Settings.'),
  /** D-6 (TBC, CA): deductions as a lower purchase price or as fee income. */
  'purchase.deductionAccounting': required(purchaseDeductionAccountingSettingSchema, 'An MD must choose how purchase deductions are booked, in Settings (ask the CA).'),
  /** A-11 (TBC, CA): interest income on settlement only, or also at each month end. */
  'ledger.interestRecognition': required(interestRecognitionSettingSchema, 'An MD must choose when interest income is recorded, in Settings (ask the CA).'),
  /** Operational placeholder (not money) until MMGC sets it: list loans in "renewals due" this many days before maturity. */
  'servicing.renewalOfferDaysBeforeMaturity': def(renewalOfferDaysSettingSchema, 7),
  /** Operational placeholder (not money): the "top-up eligible" list hides amounts below ₹1,000. */
  'servicing.topUpListMinPaise': def(topUpListMinSettingSchema, '100000'),
  /** Operational placeholder (not money): the vehicle insurance expiry reminder, days before (through Stage 2 document expiry). */
  'vehicles.insuranceReminderDays': def(insuranceReminderDaysSettingSchema, 30),
  /** Operational placeholder (not money; F-4 open): the daily auto-approval report time, IST. */
  'policies.dailyReportTime': def(dailyReportTimeSettingSchema, '08:00'),
} as const;

/** sla.hours fields the settings screen no longer shows (still in the schema so saved values read). */
export const HIDDEN_SLA_FIELDS = ['goldInTransit'] as const;
/** Stage 4: every custody / insurance setting (each required, no default; custody.weightToleranceMg reads 0 while unset). */
export const CUSTODY_SETTING_KEYS = [
  'custody.weightToleranceMg', 'custody.handoverAlert', 'custody.counterToLocker', 'custody.unfreeze', 'custody.audit', 'custody.openingLots',
  'custody.transitAlert', 'custody.runnerLocation', 'custody.syncConflict', 'insurance.check',
] as const satisfies readonly (keyof typeof SETTINGS)[];

/** Stage 3b: the money rules (each required, no default). */
export const STAGE3B_REQUIRED_SETTING_KEYS = [
  'payments.overpayment', 'payments.backdate', 'payments.upiVpa', 'servicing.interestClearing.topUp', 'servicing.interestClearing.partRelease',
  'servicing.partRelease', 'servicing.topUp', 'servicing.renewal.unpaidInterest', 'servicing.renewal.numbering', 'servicing.renewal.scheme',
  'purchase.deductions', 'purchase.shortfall', 'purchase.deductionAccounting', 'ledger.interestRecognition',
] as const satisfies readonly (keyof typeof SETTINGS)[];
/** Stage 3b: operational placeholders (defaults until MMGC sets them; listed in the contract report). */
export const STAGE3B_PLACEHOLDER_SETTING_KEYS = [
  'servicing.renewalOfferDaysBeforeMaturity', 'servicing.topUpListMinPaise', 'vehicles.insuranceReminderDays', 'policies.dailyReportTime',
] as const satisfies readonly (keyof typeof SETTINGS)[];

export type SettingKey = keyof typeof SETTINGS;
/** The saved value; `null` only for a required setting an MD has not saved yet. */
export type SettingValue<K extends SettingKey> = z.output<(typeof SETTINGS)[K]['schema']> | (typeof SETTINGS)[K]['default'];
export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];
export type RequiredSettingKey = { [K in SettingKey]: (typeof SETTINGS)[K]['required'] extends true ? K : never }[SettingKey];
/** Settings with no default (see `required`). */
export const REQUIRED_SETTING_KEYS = SETTING_KEYS.filter((k) => SETTINGS[k].required) as RequiredSettingKey[];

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
