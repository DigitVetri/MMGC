// Owner: 3a track F. Autosaved drafts of the gold-loan journey's choice steps.
// A draft holds only what the screen was showing: ids, the scheme choice, the typed amount, checklist marks and notes —
// never a name, phone or CID. It is kept per signed-in staff member and per appraisal in this browser, and drafts of
// another staff member are removed when someone else signs in on the same device.
import { z } from 'zod';
import { CHECKLIST_STATUSES } from '@mmgc/domain';
import { CHOICE_STEPS, type ChoiceState, type ChoiceStep } from './journey-model';

export interface DraftStorage {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const PREFIX = 'mmgc.goldLoanDraft.v1:';
/** Drafts older than this are dropped (the appraisal's rate will be stale by then anyway). */
export const DRAFT_MAX_AGE_MS = 7 * 24 * 3600 * 1000;

export const draftKey = (staffId: string, scope: string) => `${PREFIX}${staffId}:${scope}`;

const draftSchema = z.object({
  v: z.literal(1),
  savedAt: z.number().int(),
  step: z.enum(CHOICE_STEPS),
  schemeKey: z.string().max(100).nullable(),
  reason: z.string().max(500),
  amount: z.string().max(30),
  checklist: z.record(z.string().max(40), z.object({ status: z.enum(CHECKLIST_STATUSES), note: z.string().max(200) })),
});

export interface Draft {
  step: ChoiceStep;
  state: ChoiceState;
  savedAt: number;
}

export function loadDraft(storage: DraftStorage | null, staffId: string, scope: string, now = Date.now()): Draft | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(draftKey(staffId, scope));
    if (!raw) return null;
    const d = draftSchema.safeParse(JSON.parse(raw));
    if (!d.success || now - d.data.savedAt > DRAFT_MAX_AGE_MS) {
      storage.removeItem(draftKey(staffId, scope));
      return null;
    }
    const { step, savedAt, schemeKey, reason, amount, checklist } = d.data;
    return { step, savedAt, state: { schemeKey, reason, amount, checklist } };
  } catch {
    return null;
  }
}

export function saveDraft(storage: DraftStorage | null, staffId: string, scope: string, step: ChoiceStep, state: ChoiceState, now = Date.now()): void {
  if (!storage) return;
  try {
    storage.setItem(draftKey(staffId, scope), JSON.stringify({ v: 1, savedAt: now, step, ...state }));
  } catch { /* storage full or blocked: drafts are a convenience */ }
}

export function clearDraft(storage: DraftStorage | null, staffId: string, scope: string): void {
  try { storage?.removeItem(draftKey(staffId, scope)); } catch { /* blocked */ }
}

/** Removes every journey draft that belongs to another staff member (shared counter devices). */
export function purgeOtherStaffDrafts(storage: DraftStorage | null, staffId: string): void {
  if (!storage) return;
  try {
    const mine = `${PREFIX}${staffId}:`;
    const stale: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k?.startsWith(PREFIX) && !k.startsWith(mine)) stale.push(k);
    }
    for (const k of stale) storage.removeItem(k);
  } catch { /* blocked */ }
}

/** The browser's localStorage, or null when it is blocked (private mode, policy). */
export function browserDraftStorage(): DraftStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}
