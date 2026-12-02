import { and, auditLog, desc, eq, ilike, lt, sql, staff, type DbOrTx } from '@mmgc/db';
import { isValidAadhaar, isValidPan } from '@mmgc/domain';

export interface AuditEntryInput {
  actorStaffId: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
  ip?: string | null;
}

/** What a masked value is replaced with. */
export const MASKED = '***';

/** Denylisted words (D2): a key containing one of these words (camelCase, snake_case or an acronym run) is masked. */
const SENSITIVE_WORDS = new Set([
  'pin', 'pins', 'totp', 'token', 'tokens', 'secret', 'secrets', 'aadhaar', 'aadhar', 'pan', 'account', 'accounts', 'acct', 'uid',
  'password', 'passwords', 'otp', 'ciphertext',
]);
/** Short forms that are sensitive only as "<word> no/number" (acNo, accNo, acctNo, ac_no). */
const NUMBER_PREFIXES = new Set(['ac', 'acc', 'acct', 'pan', 'pin', 'uid', 'aadhaar', 'aadhar', 'account']);
const NUMBER_WORDS = new Set(['no', 'num', 'number', 'nbr']);
/** Aadhaar is spelt many ways (aadhar, aadhaar, adhaar): any word containing one of these is masked. */
const AADHAAR_FRAGMENTS = ['aadha', 'adhaa', 'adhar'];

/** Splits a key into lower-case words: aadhaarNumber, aadhaar_number, PANNumber, customerPANNo -> [..., 'pan', 'no']. */
function keyWords(key: string): string[] {
  return key
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** One word that glues a sensitive word to "no/number" with no boundary, as in an ALL-CAPS header: PANNO, ACCNO, AADHARNO. */
const gluedNumberWord = (w: string) =>
  [...NUMBER_WORDS].some((n) => w.endsWith(n) && NUMBER_PREFIXES.has(w.slice(0, -n.length)));

/** True for keys like pinHash, starterPin, totpSecretEnc, sessionToken, aadhaarNumber, aadharNo, PANNo, acNo, password, mobileHash. */
export function isSensitiveKey(key: string): boolean {
  const words = keyWords(key);
  if (words.some((w) => SENSITIVE_WORDS.has(w) || gluedNumberWord(w) || AADHAAR_FRAGMENTS.some((f) => w.includes(f)))) return true;
  return words.some((w, i) => (w === 'mobile' && words[i + 1] === 'hash') || (NUMBER_PREFIXES.has(w) && NUMBER_WORDS.has(words[i + 1] ?? '')));
}

/**
 * 12 digits, optionally grouped 4-4-4 by a space or hyphen, not part of a longer number — and not part of a UUID
 * (H, 3b integration: a UUID's last group of 12 Verhoeff-valid digits, or three all-digit middle groups, was masked
 * about once in 2,900 ids, so a stored result or an action item lost its id): never after 4 hex digits and a hyphen,
 * never before a hyphen and 4 hex digits.
 */
const AADHAAR_IN_TEXT = /(?<![0-9A-Za-z]|[0-9A-Fa-f]{4}-)\d{4}[ -]?\d{4}[ -]?\d{4}(?![0-9A-Za-z]|-[0-9A-Fa-f]{4})/g;
/** PAN shape (5 letters, 4 digits, 1 letter), not part of a longer code; `_` and `-` are separators (m3: file names). */
const PAN_IN_TEXT = /(?<![0-9A-Za-z])[A-Za-z]{5}\d{4}[A-Za-z](?![0-9A-Za-z])/g;

/**
 * Value scrub (defence in depth, D2): replaces every Verhoeff-valid 12-digit Aadhaar number and every PAN-shaped word
 * inside a string with MASKED, whatever key it sits under. Other numbers (phones, amounts, loan numbers) are kept.
 */
export function scrubText(text: string): string {
  return text
    .replace(AADHAAR_IN_TEXT, (m) => (isValidAadhaar(m) ? MASKED : m))
    .replace(PAN_IN_TEXT, (m) => (isValidPan(m) ? MASKED : m));
}

/**
 * JSON-safe copy for audit rows and stored results: bigint -> string, undefined -> null, the value of every
 * denylisted key (isSensitiveKey) replaced by MASKED at any depth, and Aadhaar/PAN numbers scrubbed out of every
 * other string (scrubText). Null values stay null.
 */
export function toAuditJson(value: unknown): unknown {
  if (value === undefined) return null;
  return JSON.parse(
    JSON.stringify(value, (k, v) => {
      if (k !== '' && v !== null && v !== undefined && isSensitiveKey(k)) return MASKED;
      if (typeof v === 'string') return scrubText(v);
      if (typeof v === 'number' && Number.isSafeInteger(v) && isValidAadhaar(String(v))) return MASKED;
      return typeof v === 'bigint' ? v.toString() : v;
    }),
  );
}

export async function recordAudit(db: DbOrTx, e: AuditEntryInput): Promise<void> {
  await db.insert(auditLog).values({
    actorStaffId: e.actorStaffId,
    action: e.action,
    entityType: e.entityType,
    entityId: e.entityId ?? null,
    before: toAuditJson(e.before),
    after: toAuditJson(e.after),
    reason: e.reason == null ? null : scrubText(e.reason),
    ip: e.ip ?? null,
  });
}

export interface AuditRow {
  seq: bigint;
  at: Date;
  actorStaffId: string | null;
  actorName: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  before: unknown;
  after: unknown;
  reason: string | null;
  ip: string | null;
}

export interface AuditFilter {
  entityType?: string;
  entityId?: string;
  actorStaffId?: string;
  actionPrefix?: string;
  beforeSeq?: bigint;
  limit?: number;
}

/** Rows are masked again on the way out (toAuditJson), so a row written before a denylist fix never shows a secret. */
export async function listAudit(db: DbOrTx, f: AuditFilter = {}): Promise<AuditRow[]> {
  const conds = [];
  if (f.entityType) conds.push(eq(auditLog.entityType, f.entityType));
  if (f.entityId) conds.push(eq(auditLog.entityId, f.entityId));
  if (f.actorStaffId) conds.push(eq(auditLog.actorStaffId, f.actorStaffId));
  if (f.actionPrefix) conds.push(ilike(auditLog.action, `${f.actionPrefix.replace(/[%_]/g, '')}%`));
  if (f.beforeSeq !== undefined) conds.push(lt(auditLog.seq, f.beforeSeq));
  const rows = await db
    .select({
      seq: auditLog.seq,
      at: auditLog.at,
      actorStaffId: auditLog.actorStaffId,
      actorName: staff.name,
      action: auditLog.action,
      entityType: auditLog.entityType,
      entityId: auditLog.entityId,
      before: auditLog.before,
      after: auditLog.after,
      reason: auditLog.reason,
      ip: auditLog.ip,
    })
    .from(auditLog)
    .leftJoin(staff, eq(staff.id, auditLog.actorStaffId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(auditLog.seq))
    .limit(Math.min(Math.max(f.limit ?? 50, 1), 200));
  return rows.map((r) => ({
    ...r,
    before: toAuditJson(r.before),
    after: toAuditJson(r.after),
    reason: r.reason === null ? null : scrubText(r.reason),
  }));
}

/** Returns the seq of the first tampered row, or null if the chain is intact. */
export async function verifyAuditChain(db: DbOrTx): Promise<bigint | null> {
  const r = await db.execute(sql`SELECT audit_verify()::text AS broken`);
  const broken = (r.rows[0] as { broken: string | null } | undefined)?.broken ?? null;
  return broken === null ? null : BigInt(broken);
}
