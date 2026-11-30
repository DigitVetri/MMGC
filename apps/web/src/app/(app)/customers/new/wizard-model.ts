/*
 * Registration wizard state, client-side checks and the payload for registerCustomer. Pure (no React), so it is
 * unit-tested. Error values are message keys in the `registration` namespace (`errors.<key>`).
 */
import {
  isIsoDate, isValidAadhaar, isValidBankAccount, isValidIfsc, isValidPan, isValidPincode, nameSimilarity, normalizeMobile, todayIST,
  type CustomerLanguage, type Gender,
} from '@mmgc/domain';

export const WIZARD_STEPS = ['aadhaar', 'details', 'kyc', 'duplicates', 'review'] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];

/** What the Aadhaar Secure QR gave us (decoded and checked on the server). */
export interface QrSummary {
  status: 'VERIFIED' | 'UNVERIFIED';
  name: string;
  dob: string | null;
  /** Year of birth when the QR carries only a year (dob null); compared with the typed date of birth. */
  yearOfBirth?: number | null;
  gender: Gender | null;
  careOf: string;
  address: string;
  pincode: string;
  aadhaarLast4: string;
  hasMobileHash: boolean;
}

export interface PhoneDraft {
  phone: string;
  whatsapp: boolean;
  isPrimary: boolean;
}

export interface WizardData {
  qr: QrSummary | null;
  /** Staff chose "enter manually" (no QR, or the QR could not be read). */
  manual: boolean;
  /** Manual path: full 12-digit Aadhaar (goes to the vault) or just the last 4. */
  aadhaarInput: string;
  branchId: string;
  fullName: string;
  nickname: string;
  careOf: string;
  dob: string;
  gender: Gender | '';
  address: string;
  pincode: string;
  preferredLanguage: CustomerLanguage;
  phones: PhoneDraft[];
  pan: string;
  panName: string;
  accountHolder: string;
  accountNumber: string;
  ifsc: string;
  bankName: string;
  override: { confirmed: boolean; reason: string };
  /** "May MMGC send offers on WhatsApp?" (review step); off unless the customer says yes. */
  marketingOptIn: boolean;
}

/** An empty form; `language` is the MD's default for new customers (setting customers.defaultLanguage). */
export function emptyWizard(language: CustomerLanguage = 'ta'): WizardData {
  return {
    qr: null, manual: false, aadhaarInput: '', branchId: '', fullName: '', nickname: '', careOf: '', dob: '', gender: '', address: '',
    pincode: '', preferredLanguage: language, phones: [{ phone: '', whatsapp: true, isPrimary: true }], pan: '', panName: '',
    accountHolder: '', accountNumber: '', ifsc: '', bankName: '', override: { confirmed: false, reason: '' }, marketingOptIn: false,
  };
}

const digits = (s: string) => s.replace(/[\s-]+/g, '');
const isFullAadhaarInput = (s: string) => digits(s).length > 4;
const blankToNull = (s: string) => (s.trim() === '' ? null : s.trim());

// ---------- draft ----------

/** One draft per staff member on a device (a shared desk never shows one person's draft to another). */
export const draftKey = (staffId: string) => `mmgc.registration.draft.v1:${staffId}`;
/** A draft older than this is dropped on load (an abandoned registration should not linger with personal data). */
export const DRAFT_MAX_AGE_MS = 12 * 60 * 60 * 1000;
export type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/**
 * The draft keeps only what can stay on screen: full Aadhaar, PAN and account numbers are dropped (they are typed
 * again after a reload), and the QR text itself is never part of WizardData.
 */
export function draftFromData(d: WizardData): WizardData {
  return { ...d, aadhaarInput: isFullAadhaarInput(d.aadhaarInput) ? '' : d.aadhaarInput, pan: '', accountNumber: '' };
}

export function saveDraft(storage: DraftStorage | null, staffId: string, d: WizardData, now = Date.now()): void {
  try {
    storage?.setItem(draftKey(staffId), JSON.stringify({ savedAt: now, data: draftFromData(d) }));
  } catch {
    // Private mode / blocked storage: the wizard still works, just without a draft.
  }
}

/** `keepBranch`: only staff who may choose the branch get the saved branch back (others always use their own). */
export function loadDraft(
  storage: DraftStorage | null, staffId: string, opts: { keepBranch: boolean; now?: number },
): { savedAt: number; data: WizardData } | null {
  try {
    const raw = storage?.getItem(draftKey(staffId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: unknown; data?: Partial<WizardData> };
    if (typeof parsed.savedAt !== 'number' || typeof parsed.data !== 'object' || parsed.data === null) return null;
    if ((opts.now ?? Date.now()) - parsed.savedAt > DRAFT_MAX_AGE_MS) {
      storage?.removeItem(draftKey(staffId));
      return null;
    }
    const base = emptyWizard();
    const data = { ...base, ...parsed.data, override: { ...base.override, ...parsed.data.override } };
    if (!Array.isArray(data.phones) || data.phones.length === 0) data.phones = base.phones;
    if (!opts.keepBranch) data.branchId = '';
    return { savedAt: parsed.savedAt, data: draftFromData(data) };
  } catch {
    return null;
  }
}

export function clearDraft(storage: DraftStorage | null, staffId: string): void {
  try {
    storage?.removeItem(draftKey(staffId));
  } catch {
    // ignore
  }
}

// ---------- QR consistency ----------

const comparable = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * Fields read from the Secure QR that the form now shows differently (case, spaces and punctuation ignored). Any
 * difference means the saved details are no longer the ones UIDAI signed, so the server saves the QR as UNVERIFIED.
 */
export function qrDetailMismatches(
  qr: { name: string; address: string; pincode: string; careOf: string },
  form: { fullName: string; address: string; pincode: string | null; careOf: string | null },
): ('fullName' | 'address' | 'pincode' | 'careOf')[] {
  const out: ('fullName' | 'address' | 'pincode' | 'careOf')[] = [];
  if (comparable(qr.name) !== comparable(form.fullName)) out.push('fullName');
  if (comparable(qr.address) !== comparable(form.address)) out.push('address');
  if (comparable(qr.pincode) !== comparable(form.pincode)) out.push('pincode');
  if (comparable(qr.careOf) !== comparable(form.careOf)) out.push('careOf');
  return out;
}

// ---------- payloads ----------

const filledPhones = (d: WizardData) => d.phones.filter((p) => p.phone.trim() !== '');

function aadhaarParts(d: WizardData): { aadhaarNumber: string | null; aadhaarLast4: string | null } {
  if (d.qr) return { aadhaarNumber: null, aadhaarLast4: d.qr.aadhaarLast4 || null };
  const v = digits(d.aadhaarInput);
  if (v === '') return { aadhaarNumber: null, aadhaarLast4: null };
  return isFullAadhaarInput(v) ? { aadhaarNumber: v, aadhaarLast4: null } : { aadhaarNumber: null, aadhaarLast4: v };
}

/** registerCustomer input (the server adds the QR result itself from the QR text — never trusted from the form). */
export function toRegisterPayload(d: WizardData, candidateIds: string[]) {
  return {
    ...(d.branchId ? { branchId: d.branchId } : {}),
    fullName: d.fullName.trim(),
    nickname: blankToNull(d.nickname),
    aadhaarName: d.qr ? d.qr.name : null,
    careOf: blankToNull(d.careOf),
    dob: blankToNull(d.dob),
    gender: d.gender || null,
    address: d.address.trim(),
    pincode: blankToNull(d.pincode),
    ...aadhaarParts(d),
    phones: filledPhones(d).map((p) => ({ phone: p.phone.trim(), whatsapp: p.whatsapp, isPrimary: p.isPrimary })),
    pan: blankToNull(d.pan),
    bankAccount: d.accountNumber.trim()
      ? { accountNumber: d.accountNumber.trim(), ifsc: d.ifsc.trim(), bankName: blankToNull(d.bankName) }
      : null,
    preferredLanguage: d.preferredLanguage,
    duplicateOverride: d.override.confirmed ? { reason: d.override.reason.trim(), candidateIds } : null,
    marketingOptIn: d.marketingOptIn === true,
  };
}
export type RegisterPayload = ReturnType<typeof toRegisterPayload>;

export function toDedupeInput(d: WizardData) {
  const { aadhaarNumber, aadhaarLast4 } = aadhaarParts(d);
  return {
    fullName: d.fullName.trim(),
    dob: blankToNull(d.dob),
    phones: filledPhones(d).map((p) => p.phone.trim()),
    aadhaarLast4,
    aadhaarNumber,
    pan: blankToNull(d.pan),
  };
}

// ---------- checks ----------

/** Client-side checks for one step (the server checks everything again). Keys are field ids; values message keys. */
export function stepErrors(step: WizardStep, d: WizardData, candidateCount: number): Record<string, string> {
  const e: Record<string, string> = {};
  switch (step) {
    case 'aadhaar': {
      if (!d.qr && !d.manual) e.aadhaar = 'chooseAadhaarPath';
      const v = digits(d.aadhaarInput);
      if (!d.qr && v !== '' && !(v.length === 4 ? /^\d{4}$/.test(v) : isValidAadhaar(v))) e.aadhaarInput = 'aadhaarInvalid';
      break;
    }
    case 'details': {
      if (d.fullName.trim().length < 2) e.fullName = 'nameRequired';
      if (d.address.trim() === '') e.address = 'addressRequired';
      if (d.pincode.trim() !== '' && !isValidPincode(d.pincode)) e.pincode = 'pincodeInvalid';
      if (d.dob !== '' && (!isIsoDate(d.dob) || d.dob > todayIST() || d.dob < '1900-01-01')) e.dob = 'dobInvalid';
      const seen = new Set<string>();
      d.phones.forEach((p, i) => {
        if (p.phone.trim() === '') return;
        const m = normalizeMobile(p.phone);
        if (!m) e[`phones.${i}`] = 'phoneInvalid';
        else if (seen.has(m)) e[`phones.${i}`] = 'phoneRepeated';
        else seen.add(m);
      });
      if (filledPhones(d).length === 0) e.phones = 'phoneRequired';
      break;
    }
    case 'kyc': {
      if (d.pan.trim() !== '' && !isValidPan(d.pan)) e.pan = 'panInvalid';
      if (d.accountNumber.trim() !== '') {
        if (!isValidBankAccount(d.accountNumber)) e.accountNumber = 'accountInvalid';
        if (d.ifsc.trim() === '') e.ifsc = 'ifscRequired';
      }
      if (d.ifsc.trim() !== '' && !isValidIfsc(d.ifsc)) e.ifsc = 'ifscInvalid';
      break;
    }
    case 'duplicates': {
      if (candidateCount === 0) break;
      if (!d.override.confirmed) e.override = 'overrideRequired';
      else if (d.override.reason.trim().length < 5) e.overrideReason = 'overrideReasonRequired';
      break;
    }
    case 'review':
      break;
  }
  return e;
}

/** Name match vs the Aadhaar name (0..1), null when either is missing. */
export function nameMatchScore(reference: string, other: string): number | null {
  if (reference.trim() === '' || other.trim() === '') return null;
  return nameSimilarity(reference, other);
}
