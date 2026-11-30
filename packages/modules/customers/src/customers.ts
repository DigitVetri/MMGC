// Owner: T2 (Customers & registration).
import { z } from 'zod';
import {
  and, asc, auditLog, branches, count, customerPhones, customers, desc, eq, gte, ilike, inArray, isLockNotAvailable, isNull, isUniqueViolation, kycSecrets,
  ne, or, referralPartners, sql, type DbOrTx,
} from '@mmgc/db';
import {
  CUSTOMER_LANGUAGES, GENDERS, MOBILE_MATCH_RESULTS, NAME_MATCH_THRESHOLD, isIsoDate, isUuid, isValidAadhaar, isValidBankAccount,
  isValidIfsc, isValidPan, isValidPincode, maskAadhaar, maskAccount, maskPan, maskUpiId, normaliseUpiId, UPI_ID_PATTERN, nameSimilarity, normaliseAadhaar, normaliseIfsc,
  normaliseName, normalisePan, normalizeMobile, todayIST, type AadhaarQrStatus, type KycKind, type RiskFlag,
} from '@mmgc/domain';
import {
  ConflictError, MAX_PHONES_HARD_CAP, NotFoundError, StaleEditError, ValidationError, assertCan, branchScope, decryptSecret, getSetting, lookupHash,
  parseInput, recordAudit, scrubText, type Actor,
} from '@mmgc/platform';
import { getCustomerRef } from './access';
import { nextCid } from './cid';
import { recordCustomerEvent } from './events';
import { maskNameToInitials, maskPhone, scrubPhones } from './masking';
import type {
  CustomerDetail, CustomerListQuery, CustomerListRow, CustomerSortId, DedupeInput, DuplicateCandidate, DuplicateReason, KycMaskedRow,
  Page, PhoneInput, PhoneRow, RevealKycInput,
} from './types';
import { lockIdentityVault, storeKycSecret, vaultAad } from './vault';

export { customerLoanSummaries, type CustomerLoanSummary } from './loan-summaries';
export { maskNameToInitials, maskPhone, maskPhonePartial, scrubPhones } from './masking';

/**
 * Audit actions that count toward a Compliance officer's daily reveal limit (setting customers.limits.revealsPerDay,
 * spec §2.2: every reveal is audited; a cap stops bulk harvesting): a vault number shown, or an ID-document image opened
 * — except an officer's first opening of a pending document from the verify flow that day (D1 + m-a: purpose VERIFY).
 */
export const REVEAL_AUDIT_ACTIONS = ['kyc.revealed', 'document.revealed'] as const;

/**
 * Takes the officer's reveal lock (until the caller's transaction ends) and refuses when today's reveals (IST) have
 * reached the MD's limit. Run inside the transaction that then writes the reveal's audit row.
 */
export async function assertRevealBudget(tx: DbOrTx, actor: Actor): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`kyc.reveal:${actor.staffId}`}))`);
  const { revealsPerDay } = await getSetting(tx, 'customers.limits');
  const since = new Date(`${todayIST()}T00:00:00+05:30`);
  const [{ n } = { n: 0 }] = await tx
    .select({ n: count() })
    .from(auditLog)
    .where(and(
      eq(auditLog.actorStaffId, actor.staffId), inArray(auditLog.action, [...REVEAL_AUDIT_ACTIONS]), gte(auditLog.at, since),
      // D1 + m-a: an officer's FIRST opening of a pending document to verify it, per document version per day, is free;
      // opening the same document again to verify counts like any other reveal.
      sql`not (${auditLog.action} = 'document.revealed' and coalesce(${auditLog.after}->>'purpose', '') = 'VERIFY' and not exists (
        select 1 from audit_log earlier
        where earlier.actor_staff_id = ${auditLog.actorStaffId} and earlier.action = 'document.revealed'
          and earlier.entity_id = ${auditLog.entityId} and earlier.after->>'purpose' = 'VERIFY'
          and earlier.at >= ${since} and earlier.seq < ${auditLog.seq}))`,
    ));
  if (n >= revealsPerDay) {
    throw new ConflictError(`You have reached today's limit of ${revealsPerDay} reveals. The limit resets tomorrow.`);
  }
}
export const CUSTOMER_SORT_IDS: readonly CustomerSortId[] = ['cid', 'name', 'createdAt'];
/** How many duplicate candidates a screen lists; the override must still name every candidate (all are returned). */
export const DUPLICATE_DISPLAY_LIMIT = 20;
/** Version of the consent wording shown ("May MMGC send offers on WhatsApp?"); recorded with every consent change. */
export const MARKETING_CONSENT_VERSION = 'whatsapp-offers-v1';
/** Where a consent change was made: the registration wizard, or staff on the customer's page (opt-in or opt-out). */
export const MARKETING_CONSENT_SOURCES = ['REGISTRATION', 'STAFF'] as const;
export type MarketingConsentSource = (typeof MARKETING_CONSENT_SOURCES)[number];

/** Possible duplicates found at save time; the registration must be confirmed as a different person (with a reason). */
export class DuplicateCustomerError extends ConflictError {
  constructor(public readonly candidates: DuplicateCandidate[]) {
    super('This customer may already be registered. Check the possible matches, then confirm this is a different person and give a reason.');
  }
}

// ---------- input schemas ----------

/** '' (an empty form field) means "not given". */
const blank = <T extends z.ZodType>(s: T) => z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), s.nullish());
const optText = (max: number) => blank(z.string().trim().max(max, `Keep this under ${max} characters`));

const mobileField = z.string().transform((v, ctx) => {
  const m = normalizeMobile(v);
  if (!m) {
    ctx.addIssue({ code: 'custom', message: 'Enter a 10-digit Indian mobile number' });
    return z.NEVER;
  }
  return m;
});

const dobField = z.string().superRefine((d, ctx) => {
  if (!isIsoDate(d)) ctx.addIssue({ code: 'custom', message: 'Enter the date of birth' });
  else if (d < '1900-01-01' || d > todayIST()) ctx.addIssue({ code: 'custom', message: 'Enter a date of birth in the past' });
});

const detailFields = {
  fullName: z.string().trim().min(2, 'Enter the full name').max(120, 'Keep the name under 120 characters'),
  nickname: optText(60),
  aadhaarName: optText(120),
  careOf: optText(120),
  dob: blank(dobField),
  gender: blank(z.enum(GENDERS, 'Pick a gender')),
  address: z.string().trim().min(1, 'Enter the address').max(500, 'Keep the address under 500 characters'),
  pincode: blank(z.string().trim().refine(isValidPincode, 'Enter a 6-digit pincode')),
  aadhaarLast4: blank(z.string().trim().regex(/^\d{4}$/, 'Enter the last 4 digits of the Aadhaar')),
  aadhaarNumber: blank(z.string().refine(isValidAadhaar, 'Enter a valid 12-digit Aadhaar number').transform(normaliseAadhaar)),
  pan: blank(z.string().refine(isValidPan, 'Enter a valid PAN like ABCPE1234F').transform(normalisePan)),
  bankAccount: z
    .object({
      accountNumber: z.string().refine(isValidBankAccount, 'Enter a bank account number of 9 to 18 digits').transform((v) => v.replace(/[\s-]+/g, '')),
      ifsc: z.string().refine(isValidIfsc, 'Enter a valid IFSC like SBIN0001234').transform(normaliseIfsc),
      bankName: optText(80),
    })
    .nullish(),
  upiId: blank(z.string().trim().regex(UPI_ID_PATTERN, 'Enter the UPI id, like name@bank').transform(normaliseUpiId)),
  preferredLanguage: z.enum(CUSTOMER_LANGUAGES, 'Pick a language').optional(),
  referralPartnerId: blank(z.uuid('Pick a referral partner')),
};

const overrideSchema = z.object({
  reason: z.string().trim().min(5, 'Say why this is a different person').max(300, 'Keep the reason under 300 characters')
    .transform((r) => scrubPhones(scrubText(r))),
  candidateIds: z.array(z.uuid()).max(500),
});

const phoneFields = {
  phone: mobileField,
  isPrimary: z.boolean().optional(),
  whatsapp: z.boolean().optional(),
  aadhaarMatch: z.enum(MOBILE_MATCH_RESULTS).optional(),
  label: optText(40),
};
const phoneSchema = z.object(phoneFields);
const phonePatchSchema = z.object({ ...phoneFields, duplicateOverride: overrideSchema.nullish() }).partial();
const phoneAddSchema = z.object({ ...phoneFields, duplicateOverride: overrideSchema.nullish() });

function checkLast4(d: { aadhaarNumber?: string | null; aadhaarLast4?: string | null }, ctx: z.RefinementCtx) {
  if (d.aadhaarNumber && d.aadhaarLast4 && d.aadhaarNumber.slice(-4) !== d.aadhaarLast4) {
    ctx.addIssue({ code: 'custom', path: ['aadhaarLast4'], message: 'The last 4 digits do not match the Aadhaar number' });
  }
}

const registerSchema = z
  .object({
    ...detailFields,
    branchId: z.uuid('Pick a branch').optional(),
    /** "May MMGC send offers on WhatsApp?" — consent recorded with source REGISTRATION (T0 amendment, migration 0014). */
    marketingOptIn: z.boolean().optional(),
    aadhaarQr: z.object({ status: z.enum(['VERIFIED', 'UNVERIFIED']), scannedAt: z.coerce.date() }).nullish(),
    // The MD's limit (customers.limits.phonesPerCustomer) is checked by the service; this is only the hard cap.
    phones: z.array(phoneSchema).min(1, 'Add at least one mobile number').max(MAX_PHONES_HARD_CAP, `Add at most ${MAX_PHONES_HARD_CAP} numbers`),
    duplicateOverride: overrideSchema.nullish(),
  })
  .superRefine((d, ctx) => {
    checkLast4(d, ctx);
    const numbers = d.phones.map((p) => p.phone);
    if (new Set(numbers).size !== numbers.length) ctx.addIssue({ code: 'custom', path: ['phones'], message: 'The same number is entered twice' });
    if (d.phones.filter((p) => p.isPrimary).length > 1) ctx.addIssue({ code: 'custom', path: ['phones'], message: 'Mark only one number as primary' });
  });

const updateSchema = z
  .object({ ...detailFields, duplicateOverride: overrideSchema.nullish() })
  .partial()
  .superRefine(checkLast4);

const dedupeSchema = z.object({
  fullName: z.string().max(200).default(''),
  dob: z.string().nullish(),
  phones: z.array(z.string().max(30)).max(10).optional(),
  aadhaarLast4: z.string().nullish(),
  aadhaarNumber: z.string().nullish(),
  pan: z.string().nullish(),
  excludeCustomerId: z.string().optional(),
});

const revealSchema = z.object({
  customerId: z.uuid('This customer was not found.'),
  secretId: z.uuid('This KYC value was not found.'),
  reason: z.string().trim().min(5, 'Say why you need to see the full number').max(300, 'Keep the reason under 300 characters').transform(scrubPhones),
});

// ---------- helpers ----------

type CustomerRow = typeof customers.$inferSelect;

/**
 * Customer snapshot for audit rows. Keys avoid the redaction denylist words on purpose where the value is not secret
 * (the Aadhaar *name* and *last 4* would otherwise be masked as `aadhaar*`): nameOnId = aadhaar_name, idLast4 =
 * aadhaar_last4, qrStatus = aadhaar_qr_status. Phones and full KYC values never appear here.
 */
function auditView(c: Partial<CustomerRow>): Record<string, unknown> {
  const map: Record<string, string> = { aadhaarName: 'nameOnId', aadhaarLast4: 'idLast4', aadhaarQrStatus: 'qrStatus' };
  const keep = [
    'cid', 'branchId', 'fullName', 'nickname', 'aadhaarName', 'careOf', 'dob', 'gender', 'address', 'pincode', 'aadhaarLast4',
    'aadhaarQrStatus', 'preferredLanguage', 'referralPartnerId', 'riskFlags',
  ] as const;
  const out: Record<string, unknown> = {};
  for (const k of keep) if (k in c) out[map[k] ?? k] = c[k];
  return out;
}

const maskedKyc = (kind: KycKind, last4: string, upiHandle: string | null) =>
  kind === 'AADHAAR' ? maskAadhaar(last4) : kind === 'PAN' ? maskPan(last4) : kind === 'UPI_ID' ? maskUpiId(last4, upiHandle ?? '') : maskAccount(last4);

async function currentKyc(db: DbOrTx, customerId: string): Promise<KycMaskedRow[]> {
  const rows = await db
    .select()
    .from(kycSecrets)
    .where(and(eq(kycSecrets.customerId, customerId), isNull(kycSecrets.supersededAt)))
    .orderBy(asc(kycSecrets.kind), desc(kycSecrets.createdAt));
  return rows.map((r) => ({
    id: r.id, kind: r.kind, last4: r.last4, masked: maskedKyc(r.kind, r.last4, r.upiHandle), ifsc: r.ifsc, bankName: r.bankName, upiHandle: r.upiHandle,
    createdAt: r.createdAt,
  }));
}

async function assertReferralPartner(db: DbOrTx, id: string | null | undefined): Promise<void> {
  if (!id) return;
  const [p] = await db.select({ active: referralPartners.active }).from(referralPartners).where(eq(referralPartners.id, id));
  if (!p?.active) throw new ValidationError('Pick an active referral partner.', { referralPartnerId: 'Pick an active referral partner' });
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, '\\$&');

// ---------- duplicates ----------

interface DedupeKeys {
  fullName: string;
  dob: string | null;
  phoneHashes: string[];
  aadhaarLast4: string | null;
  aadhaarHash: string | null;
  panHash: string | null;
  /** Bank account lookup hash (a joint account is a reason to override, not to skip the warning). */
  bankAccountHash?: string | null;
  /** UPI id lookup hash (decision Q5: the same duplicate rule as a bank account). */
  upiIdHash?: string | null;
  excludeCustomerId: string | null;
}

async function collectCandidates(db: DbOrTx, actor: Actor, k: DedupeKeys): Promise<DuplicateCandidate[]> {
  const reasons = new Map<string, Set<DuplicateReason>>();
  const add = (id: string, r: DuplicateReason) => {
    if (id === k.excludeCustomerId) return;
    const set = reasons.get(id) ?? new Set<DuplicateReason>();
    set.add(r);
    reasons.set(id, set);
  };
  if (k.phoneHashes.length) {
    const rows = await db.selectDistinct({ id: customerPhones.customerId }).from(customerPhones).where(inArray(customerPhones.phoneHash, k.phoneHashes));
    rows.forEach((r) => add(r.id, 'SAME_PHONE'));
  }
  for (const [kind, hash, reason] of [
    ['PAN', k.panHash, 'SAME_PAN'], ['AADHAAR', k.aadhaarHash, 'SAME_AADHAAR'], ['BANK_ACCOUNT', k.bankAccountHash ?? null, 'SAME_BANK_ACCOUNT'],
    ['UPI_ID', k.upiIdHash ?? null, 'SAME_UPI_ID'],
  ] as const) {
    if (!hash) continue;
    const rows = await db
      .selectDistinct({ id: kycSecrets.customerId })
      .from(kycSecrets)
      .where(and(eq(kycSecrets.kind, kind), eq(kycSecrets.lookupHash, hash), isNull(kycSecrets.supersededAt)));
    rows.forEach((r) => add(r.id, reason));
  }
  if (k.dob) {
    const sameDob = await db
      .select({ id: customers.id, fullName: customers.fullName, aadhaarLast4: customers.aadhaarLast4 })
      .from(customers)
      .where(eq(customers.dob, k.dob));
    for (const c of sameDob) {
      if (k.aadhaarLast4 && c.aadhaarLast4 === k.aadhaarLast4) add(c.id, 'SAME_AADHAAR_LAST4_DOB');
      if (k.fullName && nameSimilarity(k.fullName, c.fullName) >= NAME_MATCH_THRESHOLD) add(c.id, 'SIMILAR_NAME_DOB');
    }
  }
  if (reasons.size === 0) return [];
  const rows = await db
    .select({ id: customers.id, cid: customers.cid, fullName: customers.fullName, branchId: customers.branchId })
    .from(customers)
    .where(inArray(customers.id, [...reasons.keys()]));
  const scope = branchScope(actor, 'customers.view');
  return rows
    .map((c) => ({
      customerId: c.id,
      cid: c.cid,
      // Outside the actor's scope the match is still announced (registration must warn) but the name is reduced to initials.
      fullName: scope === null || c.branchId === scope ? c.fullName : maskNameToInitials(c.fullName),
      sameBranch: c.branchId === actor.branchId,
      reasons: [...reasons.get(c.id)!].sort(),
      nameScore: k.fullName ? nameSimilarity(k.fullName, c.fullName) : 0,
    }))
    .sort((a, b) => b.reasons.length - a.reasons.length || b.nameScore - a.nameScore || a.cid.localeCompare(b.cid));
}

/**
 * Duplicate gate shared by registration and edits: no candidates → ok; candidates → the override must name every one
 * (DuplicateCustomerError otherwise, carrying the full list). Returns the candidates that were overridden.
 */
async function requireDuplicateOverride(
  db: DbOrTx, actor: Actor, keys: DedupeKeys, override: { reason: string; candidateIds: string[] } | null | undefined,
): Promise<DuplicateCandidate[]> {
  // m5: an identity number about to be saved: take the identity-vault lock BEFORE looking, so an import commit running
  // now is either seen (it committed first) or sees this save (it waits for it).
  if (keys.aadhaarHash || keys.panHash || keys.bankAccountHash || keys.upiIdHash) await lockIdentityVault(db, 'WRITE');
  const candidates = await collectCandidates(db, actor, keys);
  if (candidates.length === 0) return [];
  const covered = new Set(override?.candidateIds ?? []);
  if (!override || candidates.some((c) => !covered.has(c.customerId))) throw new DuplicateCustomerError(candidates);
  return candidates;
}

const NO_KEYS: Omit<DedupeKeys, 'excludeCustomerId'> = {
  fullName: '', dob: null, phoneHashes: [], aadhaarLast4: null, aadhaarHash: null, panHash: null,
};

/** Adds risk flags to a customer (inside the caller's tx) and writes RISK_FLAGS_CHANGED; returns the new list. */
async function addRiskFlags(db: DbOrTx, actor: Actor, customerId: string, current: readonly string[], add: RiskFlag[], reason: string): Promise<RiskFlag[]> {
  const added = add.filter((f) => !current.includes(f));
  const next = [...current, ...added] as RiskFlag[];
  if (added.length === 0) return next;
  await db.update(customers).set({ riskFlags: next }).where(eq(customers.id, customerId));
  await recordCustomerEvent(db, { customerId, kind: 'RISK_FLAGS_CHANGED', actorStaffId: actor.staffId, summary: { added, reason } });
  return next;
}

/**
 * Every path that can show duplicate candidates; recorded (never the values looked up) on each customers.dedupe_lookup
 * row. IMPORT_CHECK (m10): an import check run names the customers who already hold a sheet's Aadhaar / PAN / phone.
 */
export type DedupePath = 'CHECK' | 'REGISTER' | 'EDIT' | 'PHONE' | 'DOCUMENT_FIELDS' | 'IMPORT_CHECK';

/**
 * I1: one budget for showing duplicate candidates, whatever the path (customers.limits.dedupeChecksPerHour per staff
 * member per rolling hour), so the check cannot be used to probe for people. Counted from the audit log.
 */
export async function assertDedupeBudget(db: DbOrTx, actor: Actor): Promise<void> {
  const { dedupeChecksPerHour } = await getSetting(db, 'customers.limits');
  const since = new Date(Date.now() - 3600_000);
  const [{ n } = { n: 0 }] = await db
    .select({ n: count() })
    .from(auditLog)
    .where(and(eq(auditLog.actorStaffId, actor.staffId), eq(auditLog.action, 'customers.dedupe_lookup'), gte(auditLog.at, since)));
  if (n >= dedupeChecksPerHour) {
    throw new ConflictError(`You have run the duplicate check ${dedupeChecksPerHour} times in the last hour. Wait a while, then try again.`);
  }
}

/**
 * I1: runs a save that may stop at the duplicate gate. When it does (DuplicateCustomerError: the candidates are about to
 * be shown), the same hourly budget and audit as findDuplicateCandidates apply: over the budget the save is refused
 * without naming anyone; otherwise a customers.dedupe_lookup row (path + count) is written on `db`, after the save's own
 * transaction rolled back. Inside an idempotent action `db` is the action transaction, which commits because the action
 * returns the candidates as its result.
 */
export async function guardDuplicateDisclosure<T>(db: DbOrTx, actor: Actor, via: DedupePath, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (!(e instanceof DuplicateCustomerError)) throw e;
    await assertDedupeBudget(db, actor);
    await recordAudit(db, {
      actorStaffId: actor.staffId, action: 'customers.dedupe_lookup', entityType: 'customer', entityId: null,
      after: { via, candidates: e.candidates.length }, ip: actor.ip,
    });
    throw e;
  }
}

/**
 * The duplicate gate for one customer's new values (edits, phones, ID numbers confirmed from a document): no candidates
 * → nothing; candidates → the override must name every one (DuplicateCustomerError otherwise). On an override the
 * customer is flagged DUPLICATE_OVERRIDDEN (row locked first, so a concurrent flag change is never lost) with the reason,
 * and DEDUPE_OVERRIDDEN goes on the timeline. Run inside the caller's transaction.
 */
export async function duplicateGateForCustomer(
  tx: DbOrTx, actor: Actor, customerId: string,
  keys: {
    phoneHashes?: string[]; panHash?: string | null; bankAccountHash?: string | null; aadhaarHash?: string | null;
    /** The registration identity check (N1: a DOB / last 4 filled from an Aadhaar QR): same DOB + last 4, or similar name + DOB. */
    identity?: { fullName: string; dob: string | null; aadhaarLast4: string | null };
  },
  override: { reason: string; candidateIds: string[] } | null | undefined,
): Promise<DuplicateCandidate[]> {
  const overridden = await requireDuplicateOverride(tx, actor, {
    ...NO_KEYS, ...keys.identity, phoneHashes: keys.phoneHashes ?? [], panHash: keys.panHash ?? null, bankAccountHash: keys.bankAccountHash ?? null,
    aadhaarHash: keys.aadhaarHash ?? null, excludeCustomerId: customerId,
  }, override ? { reason: scrubPhones(scrubText(override.reason.trim())), candidateIds: override.candidateIds } : override);
  if (overridden.length === 0) return [];
  const reason = scrubPhones(scrubText(override!.reason.trim()));
  if (reason.length < 5) throw new ValidationError('Say why this is a different person.', { overrideReason: 'Say why this is a different person' });
  const [cur] = await tx.select({ riskFlags: customers.riskFlags }).from(customers).where(eq(customers.id, customerId)).for('update');
  await tx.update(customers).set({ duplicateOverrideReason: reason }).where(eq(customers.id, customerId));
  await addRiskFlags(tx, actor, customerId, cur?.riskFlags ?? [], ['DUPLICATE_OVERRIDDEN'], 'duplicate warning overridden');
  await recordCustomerEvent(tx, {
    customerId, kind: 'DEDUPE_OVERRIDDEN', actorStaffId: actor.staffId, summary: { candidateCids: overridden.map((c) => c.cid), reason },
  });
  return overridden;
}

/** Duplicate warning before save (spec §2.1.7). Looks across all branches. customers.create. */
export async function findDuplicateCandidates(db: DbOrTx, actor: Actor, input: DedupeInput): Promise<DuplicateCandidate[]> {
  assertCan(actor, 'customers.create');
  const d = parseInput(dedupeSchema, input);
  await assertDedupeBudget(db, actor);
  // Advisory check: values that are not valid yet are simply not matched (registration validates them strictly).
  const phones = [...new Set((d.phones ?? []).map(normalizeMobile).filter((p): p is string => p !== null))];
  const aadhaarNo = d.aadhaarNumber && isValidAadhaar(d.aadhaarNumber) ? normaliseAadhaar(d.aadhaarNumber) : null;
  const last4 = aadhaarNo ? aadhaarNo.slice(-4) : d.aadhaarLast4 && /^\d{4}$/.test(d.aadhaarLast4.trim()) ? d.aadhaarLast4.trim() : null;
  const candidates = await collectCandidates(db, actor, {
    fullName: d.fullName.trim(),
    dob: d.dob && isIsoDate(d.dob) ? d.dob : null,
    phoneHashes: phones.map((p) => lookupHash('PHONE', p)),
    aadhaarLast4: last4,
    aadhaarHash: aadhaarNo ? lookupHash('AADHAAR', aadhaarNo) : null,
    panHash: d.pan && isValidPan(d.pan) ? lookupHash('PAN', normalisePan(d.pan)) : null,
    excludeCustomerId: d.excludeCustomerId && isUuid(d.excludeCustomerId) ? d.excludeCustomerId : null,
  });
  // Light audit trail of who looked (never the values looked up), also the counter for the hourly limit.
  await recordAudit(db, {
    actorStaffId: actor.staffId, action: 'customers.dedupe_lookup', entityType: 'customer', entityId: null,
    after: {
      via: 'CHECK', byName: !!d.fullName.trim(), byDob: !!d.dob, byPhones: phones.length, byIdNumber: !!aadhaarNo || !!last4, byTaxId: !!d.pan,
      candidates: candidates.length,
    },
    ip: actor.ip,
  });
  return candidates;
}

// ---------- register ----------

/**
 * Registers a customer in one transaction (event DEDUPE_OVERRIDDEN when a duplicate warning was overridden; optional
 * `marketingOptIn: boolean` records WhatsApp-offers consent with source REGISTRATION):
 * CID from the counter, phones (+ phone hashes), vault entries, risk flags
 * (AADHAAR_UNVERIFIED, DUPLICATE_OVERRIDDEN), customer_events REGISTERED, audit 'customer.registered' (masked).
 * Permission customers.create; branch defaults to the actor's. `input` is RegisterCustomerInput (validated here).
 *
 * AADHAAR_UNVERIFIED is set whenever no verified Secure QR backs the details (QR UNVERIFIED, or typed by hand).
 * Duplicates are re-checked inside the transaction: any candidate not named in `duplicateOverride.candidateIds`
 * throws DuplicateCustomerError (so a match that appeared after the warning is never skipped silently).
 */
export async function registerCustomer(db: DbOrTx, actor: Actor, input: unknown): Promise<{ customerId: string; cid: string }> {
  assertCan(actor, 'customers.create');
  const data = parseInput(registerSchema, input);
  const branchId = data.branchId ?? actor.branchId;
  assertCan(actor, 'customers.create', { branchId });
  const [branch] = await db.select({ id: branches.id, active: branches.active }).from(branches).where(eq(branches.id, branchId));
  if (!branch?.active) throw new ValidationError('Pick an active branch.', { branchId: 'Pick an active branch' });
  await assertReferralPartner(db, data.referralPartnerId);

  const aadhaarLast4 = data.aadhaarNumber ? data.aadhaarNumber.slice(-4) : (data.aadhaarLast4 ?? null);
  const hasPrimary = data.phones.some((p) => p.isPrimary);
  const phones = data.phones.map((p, i) => ({
    phone: p.phone, isPrimary: hasPrimary ? !!p.isPrimary : i === 0, whatsapp: !!p.whatsapp, aadhaarMatch: p.aadhaarMatch ?? 'UNCHECKED',
    label: p.label ?? null,
  }));
  const qrStatus: AadhaarQrStatus = data.aadhaarQr?.status ?? 'NOT_SCANNED';
  const riskFlags: RiskFlag[] = qrStatus === 'VERIFIED' ? [] : ['AADHAAR_UNVERIFIED'];
  const { phonesPerCustomer } = await getSetting(db, 'customers.limits');
  if (phones.length > phonesPerCustomer) {
    throw new ValidationError(`Add at most ${phonesPerCustomer} numbers.`, { phones: `Add at most ${phonesPerCustomer} numbers` });
  }
  const preferredLanguage = data.preferredLanguage ?? await getSetting(db, 'customers.defaultLanguage');

  return guardDuplicateDisclosure(db, actor, 'REGISTER', () => db.transaction(async (tx) => {
    // The CID counter row is locked until commit, so registrations run one at a time from here on and the duplicate
    // check below sees every customer committed before it (two people saving the same phone at once cannot both pass).
    // Minor 6: an import commit holds this row for its whole run; wait at most 5 seconds for it, then say so. N3: the
    // message is neutral — another registration or an import can be what holds it.
    await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
    let cid: string;
    try {
      cid = await nextCid(tx);
    } catch (e) {
      if (isLockNotAvailable(e)) throw new ConflictError('Another change is being saved; try again in a moment.');
      throw e;
    }
    await tx.execute(sql`SET LOCAL lock_timeout TO DEFAULT`);
    const candidates = await requireDuplicateOverride(tx, actor, {
      fullName: data.fullName,
      dob: data.dob ?? null,
      phoneHashes: phones.map((p) => lookupHash('PHONE', p.phone)),
      aadhaarLast4,
      aadhaarHash: data.aadhaarNumber ? lookupHash('AADHAAR', data.aadhaarNumber) : null,
      panHash: data.pan ? lookupHash('PAN', data.pan) : null,
      bankAccountHash: data.bankAccount ? lookupHash('BANK_ACCOUNT', data.bankAccount.accountNumber) : null,
      upiIdHash: data.upiId ? lookupHash('UPI_ID', data.upiId) : null,
      excludeCustomerId: null,
    }, data.duplicateOverride);
    const override = candidates.length ? data.duplicateOverride! : null;
    if (override) riskFlags.push('DUPLICATE_OVERRIDDEN');

    const [row] = await tx
      .insert(customers)
      .values({
        cid,
        branchId,
        fullName: data.fullName,
        nameNormalised: normaliseName(data.fullName),
        nickname: data.nickname ?? null,
        aadhaarName: data.aadhaarName ?? null,
        careOf: data.careOf ?? null,
        dob: data.dob ?? null,
        gender: data.gender ?? null,
        address: data.address,
        pincode: data.pincode ?? null,
        aadhaarLast4,
        aadhaarQrStatus: qrStatus,
        aadhaarQrScannedAt: data.aadhaarQr?.scannedAt ?? null,
        preferredLanguage,
        referralPartnerId: data.referralPartnerId ?? null,
        riskFlags,
        duplicateOverrideReason: override?.reason ?? null,
        marketingOptIn: data.marketingOptIn === true,
        marketingOptInAt: data.marketingOptIn === true ? new Date() : null,
        marketingOptInSource: data.marketingOptIn === true ? 'REGISTRATION' : null,
        source: 'NATIVE',
        createdBy: actor.staffId,
      })
      .returning();
    const customer = row!;
    await tx.insert(customerPhones).values(phones.map((p) => ({
      ...p, customerId: customer.id, phoneHash: lookupHash('PHONE', p.phone), createdBy: actor.staffId,
    })));

    const kyc: { kind: KycKind; last4: string }[] = [];
    const store = async (kind: KycKind, value: string, extra: { ifsc?: string; bankName?: string | null } = {}) => {
      const s = await storeKycSecret(tx, actor, { customerId: customer.id, kind, value, ...extra });
      kyc.push({ kind, last4: s.last4 });
    };
    if (data.aadhaarNumber) await store('AADHAAR', data.aadhaarNumber);
    if (data.pan) await store('PAN', data.pan);
    if (data.bankAccount) await store('BANK_ACCOUNT', data.bankAccount.accountNumber, { ifsc: data.bankAccount.ifsc, bankName: data.bankAccount.bankName ?? null });
    if (data.upiId) await store('UPI_ID', data.upiId);

    const candidateCids = candidates.map((c) => c.cid);
    await recordCustomerEvent(tx, {
      customerId: customer.id, kind: 'REGISTERED', actorStaffId: actor.staffId, entityType: 'customer', entityId: customer.id,
      summary: {
        cid, source: 'NATIVE', qrStatus, phones: phones.length,
        marketingOptIn: customer.marketingOptIn, ...(customer.marketingOptIn ? { consentVersion: MARKETING_CONSENT_VERSION } : {}),
      },
    });
    for (const k of kyc) {
      await recordCustomerEvent(tx, { customerId: customer.id, kind: 'KYC_STORED', actorStaffId: actor.staffId, summary: { kind: k.kind, last4: k.last4 } });
    }
    if (override) {
      await recordCustomerEvent(tx, {
        customerId: customer.id, kind: 'DEDUPE_OVERRIDDEN', actorStaffId: actor.staffId, summary: { candidateCids, reason: override.reason },
      });
    }
    await recordAudit(tx, {
      actorStaffId: actor.staffId,
      action: 'customer.registered',
      entityType: 'customer',
      entityId: customer.id,
      after: {
        ...auditView(customer),
        phones: phones.map((p) => ({ phone: maskPhone(p.phone), isPrimary: p.isPrimary, whatsapp: p.whatsapp, mobileCheck: p.aadhaarMatch })),
        kyc,
        marketingOptIn: customer.marketingOptIn,
        ...(customer.marketingOptIn ? { consentVersion: MARKETING_CONSENT_VERSION } : {}),
        ...(override ? { duplicateOf: candidateCids } : {}),
      },
      reason: override?.reason ?? null,
      ip: actor.ip,
    });
    return { customerId: customer.id, cid };
  }));
}

// ---------- update ----------

const EDITABLE = ['fullName', 'nickname', 'aadhaarName', 'careOf', 'dob', 'gender', 'address', 'pincode', 'preferredLanguage', 'referralPartnerId'] as const;

/** Edits details (UpdateCustomerInput); audited before/after; StaleEditError when `expectedVersion` is old. customers.edit. */
export async function updateCustomer(db: DbOrTx, actor: Actor, customerId: string, input: unknown, expectedVersion: number): Promise<void> {
  const ref = await getCustomerRef(db, actor, customerId, 'customers.edit');
  const data = parseInput(updateSchema, input);
  if (!Number.isSafeInteger(expectedVersion)) throw new ValidationError('The form could not be read. Reload the page and try again.');
  await assertReferralPartner(db, data.referralPartnerId);

  await guardDuplicateDisclosure(db, actor, 'EDIT', () => db.transaction(async (tx) => {
    // FOR UPDATE: the whole risk_flags array is written below, so a flag set meanwhile (setCustomerRiskFlag) must wait.
    const [cur] = await tx.select().from(customers).where(eq(customers.id, ref.id)).for('update');
    if (!cur || cur.version !== expectedVersion) throw new StaleEditError();
    const current = await currentKyc(tx, ref.id);
    const currentAadhaar = current.find((k) => k.kind === 'AADHAAR');

    const patch: Partial<CustomerRow> = {};
    const before: Partial<CustomerRow> = {};
    for (const k of EDITABLE) {
      const v = data[k];
      if (v === undefined || v === cur[k]) continue;
      if (k === 'fullName' || k === 'address' || k === 'preferredLanguage') {
        if (v === null) continue;
      }
      (patch as Record<string, unknown>)[k] = v;
      (before as Record<string, unknown>)[k] = cur[k];
    }
    if (data.aadhaarNumber) {
      const last4 = data.aadhaarNumber.slice(-4);
      if (last4 !== cur.aadhaarLast4) { patch.aadhaarLast4 = last4; before.aadhaarLast4 = cur.aadhaarLast4; }
    } else if (data.aadhaarLast4 !== undefined && data.aadhaarLast4 !== cur.aadhaarLast4) {
      if (currentAadhaar && data.aadhaarLast4 !== currentAadhaar.last4) {
        throw new ValidationError('Please correct the highlighted fields.', {
          aadhaarLast4: 'The last 4 digits must match the stored Aadhaar number. Enter the full number to replace it.',
        });
      }
      patch.aadhaarLast4 = data.aadhaarLast4;
      before.aadhaarLast4 = cur.aadhaarLast4;
    }
    if (patch.fullName) patch.nameNormalised = normaliseName(patch.fullName);

    const currentHash = async (kind: KycKind) => {
      const [r] = await tx
        .select({ h: kycSecrets.lookupHash })
        .from(kycSecrets)
        .where(and(eq(kycSecrets.customerId, ref.id), eq(kycSecrets.kind, kind), isNull(kycSecrets.supersededAt)));
      return r?.h ?? null;
    };
    const newHash = async (kind: 'AADHAAR' | 'PAN', value: string | null | undefined) => {
      if (!value) return null;
      const h = lookupHash(kind, value);
      return (await currentHash(kind)) === h ? null : h;
    };
    const aadhaarHash = await newHash('AADHAAR', data.aadhaarNumber);
    const panHash = await newHash('PAN', data.pan);
    // A bank account already on file for this customer is not new (accounts accumulate; see below).
    let bankAccountHash: string | null = null;
    if (data.bankAccount) {
      const h = lookupHash('BANK_ACCOUNT', data.bankAccount.accountNumber);
      const [same] = await tx
        .select({ id: kycSecrets.id })
        .from(kycSecrets)
        .where(and(eq(kycSecrets.customerId, ref.id), eq(kycSecrets.kind, 'BANK_ACCOUNT'), eq(kycSecrets.lookupHash, h), isNull(kycSecrets.supersededAt)));
      if (!same) bankAccountHash = h;
    }
    // A UPI id already on file for this customer is not new either (decision Q5: UPI ids are kept like bank accounts).
    let upiIdHash: string | null = null;
    if (data.upiId) {
      const h = lookupHash('UPI_ID', data.upiId);
      const [same] = await tx
        .select({ id: kycSecrets.id })
        .from(kycSecrets)
        .where(and(eq(kycSecrets.customerId, ref.id), eq(kycSecrets.kind, 'UPI_ID'), eq(kycSecrets.lookupHash, h), isNull(kycSecrets.supersededAt)));
      if (!same) upiIdHash = h;
    }

    // Duplicate warning for what changed only (an unrelated edit never re-warns): a confirmed override is required.
    const nameOrDob = 'fullName' in patch || 'dob' in patch;
    const last4OrDob = 'aadhaarLast4' in patch || 'dob' in patch;
    const overridden = await requireDuplicateOverride(tx, actor, {
      ...NO_KEYS,
      fullName: nameOrDob ? (patch.fullName ?? cur.fullName) : '',
      dob: ('dob' in patch ? patch.dob : cur.dob) ?? null,
      aadhaarLast4: last4OrDob ? (('aadhaarLast4' in patch ? patch.aadhaarLast4 : cur.aadhaarLast4) ?? null) : null,
      aadhaarHash,
      panHash,
      bankAccountHash,
      upiIdHash,
      excludeCustomerId: ref.id,
    }, data.duplicateOverride);

    // A VERIFIED status means the identity details are the ones UIDAI signed: changing them makes the record unverified.
    const addFlags: RiskFlag[] = [];
    const identityChanged = (['dob', 'gender', 'aadhaarName', 'aadhaarLast4'] as const).filter((k) => k in patch);
    if (cur.aadhaarQrStatus === 'VERIFIED' && identityChanged.length) {
      patch.aadhaarQrStatus = 'UNVERIFIED';
      before.aadhaarQrStatus = cur.aadhaarQrStatus;
      addFlags.push('AADHAAR_UNVERIFIED');
    }
    if (overridden.length) {
      addFlags.push('DUPLICATE_OVERRIDDEN');
      patch.duplicateOverrideReason = data.duplicateOverride!.reason;
    }
    const flagsAdded = addFlags.filter((f) => !cur.riskFlags.includes(f));
    if (flagsAdded.length) {
      patch.riskFlags = [...cur.riskFlags, ...flagsAdded];
      before.riskFlags = cur.riskFlags;
    }

    // Vault values: a new value supersedes the current one; the same value again is not stored twice.
    const kyc: { kind: KycKind; last4: string }[] = [];
    for (const [kind, value, h] of [['AADHAAR', data.aadhaarNumber, aadhaarHash], ['PAN', data.pan, panHash]] as const) {
      if (!value || !h) continue;
      const s = await storeKycSecret(tx, actor, { customerId: ref.id, kind, value });
      kyc.push({ kind, last4: s.last4 });
    }
    if (data.bankAccount && bankAccountHash) {
      const s = await storeKycSecret(tx, actor, {
        customerId: ref.id, kind: 'BANK_ACCOUNT', value: data.bankAccount.accountNumber, ifsc: data.bankAccount.ifsc, bankName: data.bankAccount.bankName ?? null,
      });
      kyc.push({ kind: 'BANK_ACCOUNT', last4: s.last4 });
    }
    if (data.upiId && upiIdHash) {
      const s = await storeKycSecret(tx, actor, { customerId: ref.id, kind: 'UPI_ID', value: data.upiId });
      kyc.push({ kind: 'UPI_ID', last4: s.last4 });
    }

    const fields = Object.keys(before);
    if (fields.length === 0 && kyc.length === 0) return;
    const updated = await tx
      .update(customers)
      .set({ ...patch, version: sql`${customers.version} + 1` })
      .where(and(eq(customers.id, ref.id), eq(customers.version, expectedVersion)))
      .returning({ id: customers.id });
    if (updated.length === 0) throw new StaleEditError();

    if (fields.length) {
      await recordCustomerEvent(tx, {
        customerId: ref.id, kind: 'EDITED', actorStaffId: actor.staffId, entityType: 'customer', entityId: ref.id,
        summary: { fields: Object.keys(auditView(before)) },
      });
    }
    for (const k of kyc) {
      await recordCustomerEvent(tx, { customerId: ref.id, kind: 'KYC_STORED', actorStaffId: actor.staffId, summary: { kind: k.kind, last4: k.last4 } });
    }
    if (flagsAdded.length) {
      await recordCustomerEvent(tx, {
        customerId: ref.id, kind: 'RISK_FLAGS_CHANGED', actorStaffId: actor.staffId,
        summary: { added: flagsAdded, reason: flagsAdded.includes('AADHAAR_UNVERIFIED') ? 'identity details changed after QR verification' : 'duplicate warning overridden' },
      });
    }
    if (overridden.length) {
      await recordCustomerEvent(tx, {
        customerId: ref.id, kind: 'DEDUPE_OVERRIDDEN', actorStaffId: actor.staffId,
        summary: { candidateCids: overridden.map((c) => c.cid), reason: data.duplicateOverride!.reason },
      });
    }
    await recordAudit(tx, {
      actorStaffId: actor.staffId,
      action: 'customer.updated',
      entityType: 'customer',
      entityId: ref.id,
      before: { cid: cur.cid, ...auditView(before) },
      after: { cid: cur.cid, ...auditView(patch), ...(kyc.length ? { kyc } : {}), ...(overridden.length ? { duplicateOf: overridden.map((c) => c.cid) } : {}) },
      reason: overridden.length ? data.duplicateOverride!.reason : null,
      ip: actor.ip,
    });
  }));
}

// ---------- reads ----------

/** By uuid or CID, within the actor's branch scope (NotFoundError outside it). customers.view. */
export async function getCustomer(db: DbOrTx, actor: Actor, idOrCid: string): Promise<CustomerDetail> {
  const ref = await getCustomerRef(db, actor, idOrCid);
  const [row] = await db
    .select({ c: customers, branchName: branches.name, partnerName: referralPartners.name })
    .from(customers)
    .innerJoin(branches, eq(branches.id, customers.branchId))
    .leftJoin(referralPartners, eq(referralPartners.id, customers.referralPartnerId))
    .where(eq(customers.id, ref.id));
  if (!row) throw new NotFoundError('This customer was not found.');
  const { c } = row;
  const phones = await listPhones(db, c.id);
  return {
    id: c.id,
    cid: c.cid,
    legacySno: c.legacySno,
    branchId: c.branchId,
    branchName: row.branchName,
    fullName: c.fullName,
    nickname: c.nickname,
    aadhaarName: c.aadhaarName,
    careOf: c.careOf,
    dob: c.dob,
    gender: c.gender,
    address: c.address,
    pincode: c.pincode,
    aadhaarLast4: c.aadhaarLast4,
    aadhaarMasked: c.aadhaarLast4 ? maskAadhaar(c.aadhaarLast4) : null,
    aadhaarQrStatus: c.aadhaarQrStatus,
    preferredLanguage: c.preferredLanguage,
    referralPartner: c.referralPartnerId && row.partnerName ? { id: c.referralPartnerId, name: row.partnerName } : null,
    riskFlags: c.riskFlags as RiskFlag[],
    source: c.source,
    phones,
    kyc: await currentKyc(db, c.id),
    marketing: { optIn: c.marketingOptIn, at: c.marketingOptInAt, source: c.marketingOptInSource },
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    version: c.version,
  };
}

async function listPhones(db: DbOrTx, customerId: string): Promise<PhoneRow[]> {
  return db
    .select({
      id: customerPhones.id, phone: customerPhones.phone, isPrimary: customerPhones.isPrimary, whatsapp: customerPhones.whatsapp,
      aadhaarMatch: customerPhones.aadhaarMatch, label: customerPhones.label,
    })
    .from(customerPhones)
    .where(eq(customerPhones.customerId, customerId))
    .orderBy(desc(customerPhones.isPrimary), asc(customerPhones.createdAt));
}

/** Server-paged, server-sorted, branch-scoped list and search (q / phone come from a POST body). customers.view. */
export async function listCustomers(db: DbOrTx, actor: Actor, query: CustomerListQuery): Promise<Page<CustomerListRow>> {
  assertCan(actor, 'customers.view');
  const page = Math.max(1, Math.floor(Number(query.page) || 1));
  const pageSize = Math.min(200, Math.max(1, Math.floor(Number(query.pageSize) || 50)));
  const scope = branchScope(actor, 'customers.view');
  const conds = [];
  if (scope) conds.push(eq(customers.branchId, scope));
  else if (query.branchId && isUuid(query.branchId)) conds.push(eq(customers.branchId, query.branchId));

  const text = query.q?.trim().slice(0, 100) ?? '';
  if (text) {
    const cidKey = text.replace(/\s+/g, '').toUpperCase();
    const name = normaliseName(text);
    const ors = [eq(customers.legacySno, text)];
    if (/^CID\d+$/.test(cidKey)) ors.push(ilike(customers.cid, `${cidKey}%`));
    if (name) ors.push(ilike(customers.nameNormalised, `%${escapeLike(name)}%`), ilike(customers.nickname, `%${escapeLike(text)}%`));
    conds.push(or(...ors)!);
  }
  if (query.phone !== undefined && query.phone.trim() !== '') {
    const m = normalizeMobile(query.phone);
    if (!m) throw new ValidationError('Enter a 10-digit mobile number to search by phone.', { phone: 'Enter a 10-digit mobile number' });
    const h = lookupHash('PHONE', m);
    conds.push(sql`exists (select 1 from ${customerPhones} where ${customerPhones.customerId} = ${customers.id} and ${customerPhones.phoneHash} = ${h})`);
  }
  const where = conds.length ? and(...conds) : undefined;

  const sortId: CustomerSortId = query.sort && CUSTOMER_SORT_IDS.includes(query.sort.id) ? query.sort.id : 'createdAt';
  const dir = (query.sort ? query.sort.desc : true) ? desc : asc;
  const orderBy =
    sortId === 'cid' ? [dir(sql`length(${customers.cid})`), dir(customers.cid)]
    : sortId === 'name' ? [dir(customers.nameNormalised), asc(customers.cid)]
    : [dir(customers.createdAt), dir(customers.cid)];

  const [{ total } = { total: 0 }] = await db.select({ total: count() }).from(customers).where(where);
  const rows = await db
    .select({
      id: customers.id,
      cid: customers.cid,
      legacySno: customers.legacySno,
      fullName: customers.fullName,
      nickname: customers.nickname,
      branchId: customers.branchId,
      branchName: branches.name,
      primaryPhone: sql<string | null>`(select ${customerPhones.phone} from ${customerPhones} where ${customerPhones.customerId} = ${customers.id} and ${customerPhones.isPrimary} limit 1)`,
      aadhaarLast4: customers.aadhaarLast4,
      riskFlags: customers.riskFlags,
      createdAt: customers.createdAt,
    })
    .from(customers)
    .innerJoin(branches, eq(branches.id, customers.branchId))
    .where(where)
    .orderBy(...orderBy)
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  return {
    rows: rows.map(({ aadhaarLast4, riskFlags, ...r }) => ({
      ...r, aadhaarMasked: aadhaarLast4 ? maskAadhaar(aadhaarLast4) : null, riskFlags: riskFlags as RiskFlag[],
    })),
    total,
    page,
    pageSize,
  };
}

// ---------- phones ----------

async function phoneRef(db: DbOrTx, actor: Actor, phoneId: string) {
  if (!isUuid(phoneId)) throw new NotFoundError('This number was not found.');
  const [p] = await db.select().from(customerPhones).where(eq(customerPhones.id, phoneId));
  if (!p) throw new NotFoundError('This number was not found.');
  await getCustomerRef(db, actor, p.customerId, 'customers.edit');
  return p;
}

const duplicatePhone = () => new ConflictError('This number is already saved for this customer.');

/** Name of the violated constraint, from the driver error or its cause. */
function constraintOf(e: unknown): string | undefined {
  let cur: unknown = e;
  for (let i = 0; i < 5 && typeof cur === 'object' && cur !== null; i++) {
    const c = (cur as { constraint?: unknown }).constraint;
    if (typeof c === 'string') return c;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}
function phoneConflict(e: unknown): unknown {
  if (!isUniqueViolation(e)) return e;
  return constraintOf(e) === 'customer_phones_one_primary'
    ? new ConflictError('Another number was made primary at the same time. Reload the customer and try again.')
    : duplicatePhone();
}

/**
 * Locks the customer row for a phone change (so the 5-number limit and the primary mark hold under concurrency),
 * checks `expectedVersion` when given and bumps the customer's version (phones are part of the record).
 */
async function lockCustomerForPhones(tx: DbOrTx, customerId: string, expectedVersion: number | undefined) {
  const [c] = await tx.select({ version: customers.version, riskFlags: customers.riskFlags }).from(customers).where(eq(customers.id, customerId)).for('update');
  if (!c) throw new NotFoundError('This customer was not found.');
  if (expectedVersion !== undefined && c.version !== expectedVersion) throw new StaleEditError();
  await tx.update(customers).set({ version: sql`${customers.version} + 1` }).where(eq(customers.id, customerId));
  return c;
}

type OverrideInput = { reason: string; candidateIds: string[] } | null | undefined;

/** Duplicate gate for a number that may belong to another customer; on override flags this customer and logs it. */
async function phoneDuplicateGate(tx: DbOrTx, actor: Actor, customerId: string, phone: string, override: OverrideInput) {
  await duplicateGateForCustomer(tx, actor, customerId, { phoneHashes: [lookupHash('PHONE', phone)] }, override);
}

/**
 * Adds a number (customers.edit). isPrimary moves the primary mark; the first number is always primary. A number that
 * belongs to another customer throws DuplicateCustomerError unless `duplicateOverride` names every candidate.
 * `expectedVersion` (optional) is the customer version the editor showed.
 */
export async function addCustomerPhone(
  db: DbOrTx, actor: Actor, customerId: string, phone: PhoneInput & { duplicateOverride?: OverrideInput }, expectedVersion?: number,
): Promise<{ id: string }> {
  const ref = await getCustomerRef(db, actor, customerId, 'customers.edit');
  const p = parseInput(phoneAddSchema, phone);
  const { phonesPerCustomer } = await getSetting(db, 'customers.limits');
  try {
    return await guardDuplicateDisclosure(db, actor, 'PHONE', () => db.transaction(async (tx) => {
      await lockCustomerForPhones(tx, ref.id, expectedVersion);
      const existing = await listPhones(tx, ref.id);
      if (existing.some((e) => e.phone === p.phone)) throw duplicatePhone();
      if (existing.length >= phonesPerCustomer) {
        throw new ValidationError(`A customer can have at most ${phonesPerCustomer} numbers.`, { phone: `At most ${phonesPerCustomer} numbers` });
      }
      await phoneDuplicateGate(tx, actor, ref.id, p.phone, p.duplicateOverride);
      const isPrimary = !!p.isPrimary || !existing.some((e) => e.isPrimary);
      if (isPrimary) await tx.update(customerPhones).set({ isPrimary: false }).where(eq(customerPhones.customerId, ref.id));
      const [row] = await tx
        .insert(customerPhones)
        .values({
          customerId: ref.id, phone: p.phone, phoneHash: lookupHash('PHONE', p.phone), isPrimary, whatsapp: !!p.whatsapp,
          aadhaarMatch: p.aadhaarMatch ?? 'UNCHECKED', label: p.label ?? null, createdBy: actor.staffId,
        })
        .returning({ id: customerPhones.id });
      const view = { phone: maskPhone(p.phone), isPrimary, whatsapp: !!p.whatsapp, label: p.label ?? null };
      await recordCustomerEvent(tx, { customerId: ref.id, kind: 'PHONE_ADDED', actorStaffId: actor.staffId, entityType: 'customer_phone', entityId: row!.id, summary: view });
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'customer.phoneAdded', entityType: 'customer', entityId: ref.id, after: view,
        reason: p.duplicateOverride?.reason ?? null, ip: actor.ip,
      });
      return { id: row!.id };
    }));
  } catch (e) {
    throw phoneConflict(e);
  }
}

/**
 * Changes a number or its flags (customers.edit). A changed number loses its Aadhaar match (checked again later) and
 * goes through the same duplicate gate as addCustomerPhone. `expectedVersion` (optional): the customer version shown.
 */
export async function updateCustomerPhone(
  db: DbOrTx, actor: Actor, phoneId: string, patch: Partial<PhoneInput> & { duplicateOverride?: OverrideInput }, expectedVersion?: number,
): Promise<void> {
  const cur = await phoneRef(db, actor, phoneId);
  const p = parseInput(phonePatchSchema, patch);
  if (p.isPrimary === false && cur.isPrimary) {
    throw new ValidationError('Make another number primary first.', { isPrimary: 'Make another number primary first' });
  }
  const set: Partial<typeof customerPhones.$inferInsert> = {};
  if (p.phone !== undefined && p.phone !== cur.phone) {
    set.phone = p.phone;
    set.phoneHash = lookupHash('PHONE', p.phone);
    set.aadhaarMatch = p.aadhaarMatch ?? 'UNCHECKED';
  } else if (p.aadhaarMatch !== undefined && p.aadhaarMatch !== cur.aadhaarMatch) set.aadhaarMatch = p.aadhaarMatch;
  if (p.isPrimary === true && !cur.isPrimary) set.isPrimary = true;
  if (p.whatsapp !== undefined && p.whatsapp !== cur.whatsapp) set.whatsapp = p.whatsapp;
  if (p.label !== undefined && (p.label ?? null) !== cur.label) set.label = p.label ?? null;
  if (Object.keys(set).length === 0) return;
  const view = (r: { phone: string; isPrimary: boolean; whatsapp: boolean; label: string | null }) => ({
    phone: maskPhone(r.phone), isPrimary: r.isPrimary, whatsapp: r.whatsapp, label: r.label,
  });
  const next = { ...cur, ...set };
  try {
    await guardDuplicateDisclosure(db, actor, 'PHONE', () => db.transaction(async (tx) => {
      await lockCustomerForPhones(tx, cur.customerId, expectedVersion);
      const [still] = await tx.select({ phone: customerPhones.phone }).from(customerPhones).where(eq(customerPhones.id, cur.id));
      if (!still || still.phone !== cur.phone) throw new StaleEditError();
      if (set.phone) {
        const [clash] = await tx
          .select({ id: customerPhones.id })
          .from(customerPhones)
          .where(and(eq(customerPhones.customerId, cur.customerId), eq(customerPhones.phone, set.phone), ne(customerPhones.id, cur.id)));
        if (clash) throw duplicatePhone();
        await phoneDuplicateGate(tx, actor, cur.customerId, set.phone, p.duplicateOverride);
      }
      if (set.isPrimary) await tx.update(customerPhones).set({ isPrimary: false }).where(eq(customerPhones.customerId, cur.customerId));
      await tx.update(customerPhones).set(set).where(eq(customerPhones.id, cur.id));
      await recordCustomerEvent(tx, {
        customerId: cur.customerId, kind: 'PHONE_CHANGED', actorStaffId: actor.staffId, entityType: 'customer_phone', entityId: cur.id,
        summary: { ...view(next), fields: Object.keys(set).filter((k) => k !== 'phoneHash') },
      });
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'customer.phoneChanged', entityType: 'customer', entityId: cur.customerId,
        before: view(cur), after: view(next), reason: p.duplicateOverride?.reason ?? null, ip: actor.ip,
      });
    }));
  } catch (e) {
    throw phoneConflict(e);
  }
}

// ---------- marketing consent ----------

const consentSchema = z.object({ optIn: z.boolean(), source: z.enum(MARKETING_CONSENT_SOURCES) });

/**
 * Records the customer's answer to "May MMGC send offers on WhatsApp?" (customers.edit, branch-scoped): opt in or
 * withdraw. Timeline EDITED { fields: ['marketingOptIn'], … } and audit 'customer.marketingConsent' with the wording version.
 */
export async function setMarketingConsent(db: DbOrTx, actor: Actor, customerId: string, input: unknown): Promise<void> {
  const ref = await getCustomerRef(db, actor, customerId, 'customers.edit');
  const d = parseInput(consentSchema, input);
  await db.transaction(async (tx) => {
    const [cur] = await tx.select({ optIn: customers.marketingOptIn }).from(customers).where(eq(customers.id, ref.id)).for('update');
    if (!cur || cur.optIn === d.optIn) return;
    await tx
      .update(customers)
      .set({ marketingOptIn: d.optIn, marketingOptInAt: new Date(), marketingOptInSource: d.source, version: sql`${customers.version} + 1` })
      .where(eq(customers.id, ref.id));
    await recordCustomerEvent(tx, {
      customerId: ref.id, kind: 'EDITED', actorStaffId: actor.staffId, entityType: 'customer', entityId: ref.id,
      summary: { fields: ['marketingOptIn'], marketingOptIn: d.optIn, source: d.source, consentVersion: MARKETING_CONSENT_VERSION },
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'customer.marketingConsent', entityType: 'customer', entityId: ref.id,
      before: { marketingOptIn: cur.optIn },
      after: { cid: ref.cid, marketingOptIn: d.optIn, source: d.source, consentVersion: MARKETING_CONSENT_VERSION },
      ip: actor.ip,
    });
  });
}

// ---------- vault ----------

/** Current masked vault rows for a customer. customers.view. */
export async function listKycMasked(db: DbOrTx, actor: Actor, customerId: string): Promise<KycMaskedRow[]> {
  const ref = await getCustomerRef(db, actor, customerId);
  return currentKyc(db, ref.id);
}

/**
 * kyc.reveal (COMPLIANCE only): decrypts one vault value after a typed reason. Writes audit 'kyc.revealed'
 * (kind + last4 + reason, never the value) and customer_events KYC_REVEALED. At most customers.limits.revealsPerDay
 * reveals (numbers and ID-document images together) per officer per IST day (assertRevealBudget). Only current (not superseded)
 * values can be revealed.
 * Returns `{ secret }` — a denylisted key, so the value is masked wherever a result is stored or logged. The web action
 * must NOT use idempotency storage (`gatedAction({ permission: 'kyc.reveal', idempotency: false }, …)`): a reveal is
 * read-only apart from its audit row, and its result must never be persisted.
 */
export async function revealKycSecret(db: DbOrTx, actor: Actor, input: RevealKycInput): Promise<{ secret: string }> {
  assertCan(actor, 'kyc.reveal');
  const data = parseInput(revealSchema, input);
  const ref = await getCustomerRef(db, actor, data.customerId, 'kyc.reveal');
  return db.transaction(async (tx) => {
    await assertRevealBudget(tx, actor);
    const [s] = await tx
      .select()
      .from(kycSecrets)
      // Current values only: a superseded value is history, not offered for reveal in Stage 2.
      .where(and(eq(kycSecrets.id, data.secretId), eq(kycSecrets.customerId, ref.id), isNull(kycSecrets.supersededAt)));
    if (!s) throw new NotFoundError('This KYC value was not found. It may have been replaced; reload the customer.');
    const secret = decryptSecret(s.ciphertext, vaultAad(ref.id, s.kind));
    await recordCustomerEvent(tx, {
      customerId: ref.id, kind: 'KYC_REVEALED', actorStaffId: actor.staffId, entityType: 'kyc_secret', entityId: s.id,
      summary: { kind: s.kind, last4: s.last4 },
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'kyc.revealed', entityType: 'customer', entityId: ref.id,
      after: { cid: ref.cid, vaultEntryId: s.id, kind: s.kind, last4: s.last4 }, reason: data.reason, ip: actor.ip,
    });
    return { secret };
  });
}

// ---------- review (I7, decision 30 Nov) ----------

const clearFlagSchema = z.object({
  reason: z.string({ message: 'Say what you checked' }).trim().min(5, 'Say what you checked').max(300, 'Keep the reason under 300 characters')
    .transform((r) => scrubPhones(scrubText(r))),
});

/**
 * customers.review (Compliance): clears IMPORTED_UNCHECKED once an imported customer's record has been checked, with a
 * reason. Row locked; timeline RISK_FLAGS_CHANGED { removed, reason }; audit customer.riskFlagCleared. Other flags stay
 * (AADHAAR_UNVERIFIED clears only through a verified Aadhaar QR).
 */
export async function clearImportedUnchecked(db: DbOrTx, actor: Actor, customerId: string, input: { reason: string }): Promise<void> {
  const ref = await getCustomerRef(db, actor, customerId, 'customers.review');
  const { reason } = parseInput(clearFlagSchema, input);
  await db.transaction(async (tx) => {
    const [cur] = await tx.select({ riskFlags: customers.riskFlags }).from(customers).where(eq(customers.id, ref.id)).for('update');
    if (!cur?.riskFlags.includes('IMPORTED_UNCHECKED')) throw new ValidationError('This customer is not marked "imported, not checked".');
    const next = cur.riskFlags.filter((f) => f !== 'IMPORTED_UNCHECKED');
    await tx.update(customers).set({ riskFlags: next }).where(eq(customers.id, ref.id));
    await recordCustomerEvent(tx, {
      customerId: ref.id, kind: 'RISK_FLAGS_CHANGED', actorStaffId: actor.staffId, entityType: 'customer', entityId: ref.id,
      summary: { removed: ['IMPORTED_UNCHECKED'], reason },
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'customer.riskFlagCleared', entityType: 'customer', entityId: ref.id,
      before: { riskFlags: cur.riskFlags }, after: { cid: ref.cid, removed: ['IMPORTED_UNCHECKED'], riskFlags: next }, reason, ip: actor.ip,
    });
  });
}

/**
 * The MD's choice for lending to a customer who carries a risk flag (setting customers.flaggedLoanPolicy). Stage 2 only
 * defines and reads it; Stage 3a enforces it when a loan is raised: 'UNSET' must refuse the loan with "the MD must
 * choose a policy for flagged customers" (money-changing choice: no silent default).
 */
export async function flaggedCustomerLoanPolicy(db: DbOrTx): Promise<'BLOCK' | 'WARN' | 'UNSET'> {
  return (await getSetting(db, 'customers.flaggedLoanPolicy')) ?? 'UNSET';
}
