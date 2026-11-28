import { describe, expect, it } from 'vitest';
import { DRAFT_MAX_AGE_MS, clearDraft, draftKey, loadDraft, purgeOtherStaffDrafts, saveDraft, type DraftStorage } from './draft';
import {
  amountLtvBps, amountPaise, checklistPayload, initialChoice, schemeKey, stepForField, stepProblems, type ChecklistItem, type SchemeOffer,
} from './journey-model';

const offer = (id: string, over: Partial<SchemeOffer> = {}): SchemeOffer => ({
  key: schemeKey(id, 1), schemeId: id, schemeVersion: 1, code: id.toUpperCase(), name: `Scheme ${id}`, eligible: true, reasons: [],
  eligiblePaise: '10000000', ltvBps: 7000, maxLtvBps: 7500, rateBps: 200, interestBasis: 'MONTHLY_RATE', best: false, inactive: false,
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
