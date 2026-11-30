import { describe, expect, it } from 'vitest';
import { DRAFT_MAX_AGE_MS, clearDraft, draftKey, loadDraft, purgeOtherStaffDrafts, saveDraft, type DraftStorage } from './draft';
import {
  amountLtvBps, amountPaise, carryChoice, checklistPayload, resubmitSections, resubmitTarget, draftScope, fieldsChangedBy, initialChoice, offerUsable, schemeKey, stepForField, stepProblems, type ChecklistItem, type SchemeOffer,
} from './journey-model';

const offer = (id: string, over: Partial<SchemeOffer> = {}): SchemeOffer => ({
  key: schemeKey(id, 1), schemeId: id, schemeVersion: 1, code: id.toUpperCase(), name: `Scheme ${id}`, eligible: true, reasons: [],
  eligiblePaise: '10000000', ltvBps: 7000, maxLtvBps: 7500, rateBps: 200, interestBasis: 'MONTHLY_RATE', best: false, inactive: false, superseded: false,
  minAmountPaise: null, maxAmountPaise: null, tenure: { unit: 'MONTHS', count: 12 }, ...over,
});
const OFFERS = [offer('a', { best: true }), offer('b', { eligiblePaise: '8000000', minAmountPaise: '2000000' }), offer('c', { eligible: false, eligiblePaise: '0' })];
const ITEMS: ChecklistItem[] = [
  { code: 'AADHAAR', label: 'Aadhaar', required: true, onFile: false },
  { code: 'PHOTO', label: 'Photo', required: true, onFile: true },
  { code: 'BILL', label: 'Bill', required: false, onFile: false },
];

describe('gold-loan journey rules', () => {
  it('starts on the recommended scheme with every checklist item not marked', () => {
    const s = initialChoice(OFFERS, ITEMS);
    expect(s.schemeKey).toBe('a:1');
    expect(Object.values(s.checklist).map((c) => c.status)).toEqual(['NOT_MARKED', 'NOT_MARKED', 'NOT_MARKED']);
    // No recommendation (MD has not chosen a best-fit rule), or it is no longer usable: nothing pre-selected.
    expect(initialChoice([offer('a')], []).schemeKey).toBeNull();
    expect(initialChoice([offer('a', { best: true, inactive: true })], []).schemeKey).toBeNull();
    expect(initialChoice([offer('a', { best: true, superseded: true })], []).schemeKey).toBeNull();
  });
  it('a scheme switched off or changed by an MD since the appraisal cannot be chosen (eligibility must be checked again)', () => {
    expect(offerUsable(offer('a'))).toBe(true);
    expect(offerUsable(offer('a', { eligible: false }))).toBe(false);
    expect(offerUsable(offer('a', { inactive: true }))).toBe(false);
    expect(offerUsable(offer('a', { superseded: true }))).toBe(false);
    const offers = [offer('a', { superseded: true })];
    expect(stepProblems('scheme', { ...initialChoice(offers, []), schemeKey: 'a:1' }, offers, [])).toEqual({ schemeId: 'chooseEligible' });
  });
  it('scheme step: a scheme must be chosen and eligible; a reason only when the recommended one is passed over', () => {
    const s = initialChoice(OFFERS, ITEMS);
    expect(stepProblems('scheme', s, OFFERS, ITEMS)).toEqual({});
    expect(stepProblems('scheme', { ...s, schemeKey: null }, OFFERS, ITEMS)).toEqual({ schemeId: 'chooseScheme' });
    expect(stepProblems('scheme', { ...s, schemeKey: 'c:1' }, OFFERS, ITEMS)).toEqual({ schemeId: 'chooseEligible' });
    expect(stepProblems('scheme', { ...s, schemeKey: 'b:1' }, OFFERS, ITEMS)).toEqual({ schemeChoiceReason: 'reasonNeeded' });
    expect(stepProblems('scheme', { ...s, schemeKey: 'b:1', reason: 'Lower limit' }, OFFERS, ITEMS)).toEqual({});
    const noBest = OFFERS.map((o) => ({ ...o, best: false }));
    expect(stepProblems('scheme', { ...s, schemeKey: 'b:1' }, noBest, ITEMS)).toEqual({});
  });
  it('amount step: rupees, more than zero, within eligible and the scheme’s limits', () => {
    const s = { ...initialChoice(OFFERS, ITEMS), schemeKey: 'b:1' };
    expect(stepProblems('amount', { ...s, amount: '' }, OFFERS, ITEMS)).toEqual({ amountPaise: 'amountInvalid' });
    expect(stepProblems('amount', { ...s, amount: 'abc' }, OFFERS, ITEMS)).toEqual({ amountPaise: 'amountInvalid' });
    expect(stepProblems('amount', { ...s, amount: '0' }, OFFERS, ITEMS)).toEqual({ amountPaise: 'amountPositive' });
    expect(stepProblems('amount', { ...s, amount: '80,000.01' }, OFFERS, ITEMS)).toEqual({ amountPaise: 'amountAboveEligible' });
    expect(stepProblems('amount', { ...s, amount: '19,999' }, OFFERS, ITEMS)).toEqual({ amountPaise: 'amountBelowMin' });
    expect(stepProblems('amount', { ...s, amount: '80,000' }, OFFERS, ITEMS)).toEqual({});
    expect(amountPaise('1,20,000.50')).toBe(12_000_050n);
    expect(amountLtvBps(7_200_000n, '14400000')).toBe(5000);
    expect(amountLtvBps(null, '14400000')).toBeNull();
  });
  it('documents step: a required item must be with us unless it is already on file', () => {
    const s = initialChoice(OFFERS, ITEMS);
    expect(stepProblems('documents', s, OFFERS, ITEMS)).toEqual({ 'checklist.AADHAAR': 'documentNeeded' });
    s.checklist.AADHAAR = { status: 'WITH_US', note: ' seen ' };
    expect(stepProblems('documents', s, OFFERS, ITEMS)).toEqual({});
    expect(checklistPayload(s, ITEMS)).toEqual([
      { itemCode: 'AADHAAR', status: 'WITH_US', note: 'seen' }, { itemCode: 'PHOTO', status: 'NOT_MARKED', note: null },
      { itemCode: 'BILL', status: 'NOT_MARKED', note: null },
    ]);
  });
  it('review collects every step’s problems; server field errors map back to their step', () => {
    expect(Object.keys(stepProblems('review', { ...initialChoice(OFFERS, ITEMS), schemeKey: null }, OFFERS, ITEMS)).sort())
      .toEqual(['amountPaise', 'checklist.AADHAAR', 'schemeId']);
    expect(['schemeId', 'schemeChoiceReason', 'amountPaise', 'checklist.PHOTO', '_'].map(stepForField)).toEqual(['scheme', 'scheme', 'amount', 'documents', 'review']);
  });
});

class MemoryStorage implements DraftStorage {
  m = new Map<string, string>();
  get length() { return this.m.size; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
}

describe('journey drafts', () => {
  const state = { schemeKey: 'a:1', reason: '', amount: '50,000', checklist: { AADHAAR: { status: 'WITH_US' as const, note: '' } } };
  it('round-trips per staff member and appraisal, and holds no personal data', () => {
    const st = new MemoryStorage();
    saveDraft(st, 's1', 'ap1', 'amount', state, 1000);
    expect(loadDraft(st, 's1', 'ap1', 2000)).toEqual({ step: 'amount', state, savedAt: 1000 });
    expect(loadDraft(st, 's2', 'ap1', 2000)).toBeNull();
    expect(Object.keys(JSON.parse(st.getItem(draftKey('s1', 'ap1'))!)).sort()).toEqual(['amount', 'checklist', 'reason', 'savedAt', 'schemeKey', 'step', 'v']);
    clearDraft(st, 's1', 'ap1');
    expect(st.length).toBe(0);
  });
  it('drops old or unreadable drafts', () => {
    const st = new MemoryStorage();
    saveDraft(st, 's1', 'ap1', 'amount', state, 0);
    expect(loadDraft(st, 's1', 'ap1', DRAFT_MAX_AGE_MS + 1)).toBeNull();
    expect(st.length).toBe(0);
    st.setItem(draftKey('s1', 'ap2'), '{"v":1,"step":"nope"}');
    expect(loadDraft(st, 's1', 'ap2')).toBeNull();
    st.setItem(draftKey('s1', 'ap3'), 'not json');
    expect(loadDraft(st, 's1', 'ap3')).toBeNull();
    expect(loadDraft(null, 's1', 'ap1')).toBeNull();
  });
  it('removes other staff members’ drafts on a shared device, and leaves other keys alone', () => {
    const st = new MemoryStorage();
    saveDraft(st, 's1', 'ap1', 'scheme', state);
    saveDraft(st, 's2', 'ap1', 'scheme', state);
    st.setItem('theme', 'dark');
    purgeOtherStaffDrafts(st, 's1');
    expect([...st.m.keys()].sort()).toEqual([draftKey('s1', 'ap1'), 'theme']);
  });
});

describe('draft scope and server errors', () => {
  it('ties a draft to the version the screen was built on, so fresher server data is never overridden', () => {
    expect(draftScope({ kind: 'submit', appraisalId: 'a1', appraisalVersion: 3 })).toBe('a1:v3');
    const initial = { schemeKey: null, reason: '', amount: '', checklist: {} };
    expect(draftScope({ kind: 'resubmit', requestId: 'r1', expectedVersion: 4, initial })).toBe('request:r1:v4');
    expect(draftScope({ kind: 'resubmit', requestId: 'r1', expectedVersion: 5, initial })).not.toBe(draftScope({ kind: 'resubmit', requestId: 'r1', expectedVersion: 4, initial }));
    // Resubmitting on another appraisal is its own draft (its schemes and amounts differ).
    expect(draftScope({ kind: 'resubmit', requestId: 'r1', expectedVersion: 4, initial, appraisalId: 'a2' })).toBe('request:r1:v4:a2');
  });
  it('switching a sent-back request to another appraisal keeps what still fits the new appraisal', () => {
    const prev = { schemeKey: 'b:1', reason: 'Lower limit', amount: '72,000', checklist: { AADHAAR: { status: 'WITH_US' as const, note: 'seen' }, GONE: { status: 'WITH_US' as const, note: '' } } };
    const kept = carryChoice(prev, OFFERS, ITEMS);
    expect(kept).toEqual({
      schemeKey: 'b:1', reason: 'Lower limit', amount: '72,000',
      checklist: { AADHAAR: { status: 'WITH_US', note: 'seen' }, PHOTO: { status: 'NOT_MARKED', note: '' }, BILL: { status: 'NOT_MARKED', note: '' } },
    });
    // The scheme is not offered (or not usable) on the new appraisal: back to its recommendation.
    expect(carryChoice({ ...prev, schemeKey: 'c:1' }, OFFERS, ITEMS).schemeKey).toBe('a:1');
    expect(carryChoice({ ...prev, schemeKey: 'zz:9' }, OFFERS, ITEMS).schemeKey).toBe('a:1');
  });
  it('names the server field errors a change clears', () => {
    expect(fieldsChangedBy({ amount: '1' })).toEqual(['amountPaise']);
    expect(fieldsChangedBy({ reason: 'x' })).toEqual(['schemeChoiceReason']);
    expect(fieldsChangedBy({ schemeKey: 'a:1' })).toEqual(['schemeId', 'schemeVersion', 'schemeChoiceReason', 'amountPaise']);
  });
});

describe('sending a returned request again', () => {
  it('uses another appraisal only when it is one of the offered others (a forged ?use= keeps the own one)', () => {
    expect(resubmitTarget('own', ['a2', 'a3'], 'a3')).toEqual({ id: 'a3', switched: true });
    expect(resubmitTarget('own', ['a2'], 'forged')).toEqual({ id: 'own', switched: false });
    expect(resubmitTarget('own', ['a2'], null)).toEqual({ id: 'own', switched: false });
    expect(resubmitTarget(null, [], null)).toEqual({ id: null, switched: false });
  });
  it('offers the other appraisals even when the request’s own appraisal cannot be read (that is when staff need them)', () => {
    expect(resubmitSections(['a2'], { id: 'own', switched: false }, false)).toEqual({ picker: true, steps: false, ownUnusable: true });
    expect(resubmitSections(['a2'], { id: 'a2', switched: true }, true)).toEqual({ picker: true, steps: true, ownUnusable: false });
    expect(resubmitSections([], { id: 'own', switched: false }, true)).toEqual({ picker: false, steps: true, ownUnusable: false });
    expect(resubmitSections([], { id: 'own', switched: false }, false)).toEqual({ picker: false, steps: false, ownUnusable: true });
  });
});
