// Owner: 3a track F. Pure rules of the gold-loan journey screens (the server repeats every check on submit).
import { computeLtvBps, parseRupees, type ChecklistStatus } from '@mmgc/domain';

/** The whole journey, for the step indicator. */
export const JOURNEY_STEPS = ['customer', 'appraisal', 'scheme', 'amount', 'documents', 'review'] as const;
export type JourneyStep = (typeof JOURNEY_STEPS)[number];

/** The steps after an appraisal is chosen (one client screen, saved as a draft). */
export const CHOICE_STEPS = ['scheme', 'amount', 'documents', 'review'] as const;
export type ChoiceStep = (typeof CHOICE_STEPS)[number];

/** One scheme the appraisal was valued under, as the screen needs it (paise as strings: they cross to the client). */
export interface SchemeOffer {
  key: string;
  schemeId: string;
  schemeVersion: number;
  code: string;
  name: string;
  eligible: boolean;
  reasons: string[];
  eligiblePaise: string;
  ltvBps: number | null;
  maxLtvBps: number | null;
  rateBps: number;
  interestBasis: 'MONTHLY_RATE' | 'ANNUAL_RATE';
  /** The appraisal's recommendation (best fit) — only when an MD has chosen a best-fit rule. */
  best: boolean;
  /** Switched off since the appraisal. */
  inactive: boolean;
  /** An MD saved a newer version of the scheme since the appraisal: its eligibility must be checked again (refused at submit). */
  superseded: boolean;
  minAmountPaise: string | null;
  maxAmountPaise: string | null;
  tenure: { unit: 'DAYS' | 'MONTHS'; count: number } | null;
}

export interface ChecklistItem {
  code: string;
  label: string;
  required: boolean;
  /** A current document of the item's type is already on file for the customer. */
  onFile: boolean;
}

export interface ChoiceState {
  schemeKey: string | null;
  reason: string;
  /** Rupees as typed. */
  amount: string;
  checklist: Record<string, { status: ChecklistStatus; note: string }>;
}

export const schemeKey = (schemeId: string, schemeVersion: number) => `${schemeId}:${schemeVersion}`;

/** An offer that can be chosen: eligible, still switched on, and still the scheme's latest version. */
export const offerUsable = (o: Pick<SchemeOffer, 'eligible' | 'inactive' | 'superseded'>): boolean => o.eligible && !o.inactive && !o.superseded;

/** The starting choice: the recommended scheme when there is one (and it is still usable), nothing else chosen. */
export function initialChoice(offers: readonly SchemeOffer[], items: readonly ChecklistItem[]): ChoiceState {
  const best = offers.find((o) => o.best && offerUsable(o));
  return {
    schemeKey: best?.key ?? null,
    reason: '',
    amount: '',
    checklist: Object.fromEntries(items.map((i) => [i.code, { status: 'NOT_MARKED' as ChecklistStatus, note: '' }])),
  };
}

/** Paise from what was typed; null when it is not an amount. */
export function amountPaise(text: string): bigint | null {
  if (text.trim() === '') return null;
  try {
    return parseRupees(text);
  } catch {
    return null;
  }
}

/** LTV of the typed amount against the appraisal's metal value. */
export const amountLtvBps = (amount: bigint | null, metalValuePaise: string): number | null =>
  amount === null ? null : computeLtvBps(amount, BigInt(metalValuePaise));

/** Problems on one step, as i18n keys under `goldLoan.problems` (field → key). Empty = the step is complete. */
export function stepProblems(step: ChoiceStep, s: ChoiceState, offers: readonly SchemeOffer[], items: readonly ChecklistItem[]): Record<string, string> {
  const out: Record<string, string> = {};
  const offer = offers.find((o) => o.key === s.schemeKey) ?? null;
  const hasBest = offers.some((o) => o.best);
  if (step === 'scheme' || step === 'review') {
    if (!offer) out.schemeId = 'chooseScheme';
    else if (!offerUsable(offer)) out.schemeId = 'chooseEligible';
    else if (hasBest && !offer.best && s.reason.trim().length < 3) out.schemeChoiceReason = 'reasonNeeded';
  }
  if (step === 'amount' || step === 'review') {
    const a = amountPaise(s.amount);
    if (a === null) out.amountPaise = 'amountInvalid';
    else if (a <= 0n) out.amountPaise = 'amountPositive';
    else if (offer) {
      if (a > BigInt(offer.eligiblePaise)) out.amountPaise = 'amountAboveEligible';
      else if (offer.minAmountPaise !== null && a < BigInt(offer.minAmountPaise)) out.amountPaise = 'amountBelowMin';
      else if (offer.maxAmountPaise !== null && a > BigInt(offer.maxAmountPaise)) out.amountPaise = 'amountAboveMax';
    }
  }
  if (step === 'documents' || step === 'review') {
    for (const i of items) {
      if (i.required && !i.onFile && s.checklist[i.code]?.status !== 'WITH_US') out[`checklist.${i.code}`] = 'documentNeeded';
    }
  }
  return out;
}

/** The step a (server) field error belongs to, so the screen can send the user back to it. */
export function stepForField(field: string): ChoiceStep {
  if (field === 'schemeId' || field === 'schemeChoiceReason' || field === 'schemeVersion') return 'scheme';
  if (field === 'amountPaise') return 'amount';
  if (field.startsWith('checklist')) return 'documents';
  return 'review';
}

/** What the submit form sends for the checklist (every template item, notes trimmed). */
export function checklistPayload(s: ChoiceState, items: readonly ChecklistItem[]) {
  return items.map((i) => {
    const c = s.checklist[i.code];
    return { itemCode: i.code, status: c?.status ?? 'NOT_MARKED', note: c?.note.trim() ? c.note.trim() : null };
  });
}

export type ChoiceMode =
  | { kind: 'submit'; appraisalId: string; appraisalVersion: number }
  /** `appraisalId`: resubmitting on another COMPLETED appraisal of the customer instead of the request's own. */
  | { kind: 'resubmit'; requestId: string; expectedVersion: number; initial: ChoiceState; appraisalId?: string };

/**
 * The draft key's scope: the appraisal or request AND the version the screen was built on, so a draft never overrides
 * fresher server data (a request sent back again, or a re-completed appraisal, starts clean).
 */
export const draftScope = (m: ChoiceMode): string =>
  m.kind === 'submit'
    ? `${m.appraisalId}:v${m.appraisalVersion}`
    : `request:${m.requestId}:v${m.expectedVersion}${m.appraisalId ? `:${m.appraisalId}` : ''}`;

/**
 * The sent-back request's choice carried to another appraisal: the scheme while the new appraisal still offers it usably
 * (else the new recommendation, if any), the reason and typed amount (re-checked on every step), and the checklist marks
 * of items the template still has.
 */
export function carryChoice(prev: ChoiceState, offers: readonly SchemeOffer[], items: readonly ChecklistItem[]): ChoiceState {
  const fresh = initialChoice(offers, items);
  const same = offers.find((o) => o.key === prev.schemeKey && offerUsable(o));
  return {
    schemeKey: same ? same.key : fresh.schemeKey,
    reason: prev.reason,
    amount: prev.amount,
    checklist: Object.fromEntries(items.map((i) => [i.code, prev.checklist[i.code] ?? fresh.checklist[i.code]!])),
  };
}

/** The submit fields (server field-error keys) a change to the choice touches. */
export function fieldsChangedBy(patch: Partial<ChoiceState>): string[] {
  const out: string[] = [];
  if ('schemeKey' in patch) out.push('schemeId', 'schemeVersion', 'schemeChoiceReason', 'amountPaise');
  if ('reason' in patch) out.push('schemeChoiceReason');
  if ('amount' in patch) out.push('amountPaise');
  return out;
}

/** The appraisal a returned request is corrected on: one of the offered others when `use` names it, else its own. */
export function resubmitTarget(ownId: string | null, otherIds: readonly string[], use: string | null): { id: string | null; switched: boolean } {
  return use !== null && otherIds.includes(use) ? { id: use, switched: true } : { id: ownId, switched: false };
}

/**
 * What the "correct and send again" section shows: the appraisal picker whenever other appraisals can be chosen (also,
 * and especially, when the request's own appraisal cannot be read), the steps only for a usable chosen appraisal, and a
 * note when the own one is unusable.
 */
export function resubmitSections(otherIds: readonly string[], target: { id: string | null; switched: boolean }, chosenUsable: boolean) {
  return { picker: otherIds.length > 0, steps: chosenUsable, ownUnusable: !target.switched && !chosenUsable };
}
