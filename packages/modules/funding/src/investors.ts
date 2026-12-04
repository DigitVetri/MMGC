// Stage 7 · D — investors (PDF §7.7; DV 7.168–7.175, 7.216, 7.234; decision 28 Nov on TDS). Investment enters an investor
// of a relation and form investors.eligibility allows (none recordable until the lawyer's answer is set), with KYC files
// and a nominee; Compliance verifies the KYC (≠ who entered). WhatsApp statements only with consent, recorded and dated.
// Accounts sets the TDS profile. Holds stop payouts until someone else clears them. Payout bank accounts: added by
// Investment with a proof, verified by Accounts (≠); a change is a new account, the old one retired with a reason.
import { randomUUID } from 'node:crypto';
import {
  and, asc, counters, desc, eq, ilike, investorBankAccounts, investorPayouts, investorHolds, investors, investments, isNull, or, sql, staff, type DbOrTx,
} from '@mmgc/db';
import {
  INVESTOR_ACCOUNT_PROOFS, INVESTOR_FILE_KEY, INVESTOR_FORMS, INVESTOR_HOLD_KINDS, INVESTOR_PAN_STATUSES, INVESTOR_RELATIONS, financialYearStart, ipmFeeSchema,
  type InvestorForm, type InvestorHoldKind, type InvestorRelation, type InvestorStatus,
} from '@mmgc/domain';
import { stripPhotoMetadata } from '@mmgc/lending';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, assertDifferentPeople, can, completeActionItemsByDedupeKey, createActionItem,
  encryptSecret, filesBucket, getRequiredSetting, keyedHash, normaliseLookupValue, parseInput, putObject, recordAudit, sniffDocumentMime, type Actor,
} from '@mmgc/platform';
import { z } from 'zod';

type S3Client = Parameters<typeof putObject>[0];
const uuid = z.uuid();
const phone = z.string().trim().regex(/^[6-9][0-9]{9}$/, 'A 10-digit mobile number');
const note = z.string().trim().min(3, 'Write a few words').max(1000);
const isoDate = z.iso.date('Enter a date');
const fileKey = z.string().regex(INVESTOR_FILE_KEY, 'Upload the file again');
const isUniqueViolation = (e: unknown) => (e as { code?: string } | null)?.code === '23505' || (e as { cause?: { code?: string } } | null)?.cause?.code === '23505';
const istToday = (now = new Date()) => new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);

const createSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  phone,
  email: z.email('Enter an e-mail address').nullable().optional(),
  branchId: uuid,
  relation: z.enum(INVESTOR_RELATIONS, 'Choose how the investor is related to MMGC'),
  form: z.enum(INVESTOR_FORMS, 'Choose the investor\'s legal form'),
  dateOfBirth: isoDate.nullable().optional(),
  pan: z.string().trim().toUpperCase().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, 'A PAN looks like ABCDE1234F').nullable().optional(),
  nomineeName: z.string().trim().min(2).max(120).nullable().optional(),
  nomineeRelation: z.string().trim().min(2).max(60).nullable().optional(),
  nomineePhone: phone.nullable().optional(),
  agent: z.object({ name: z.string().trim().min(2).max(120), fee: ipmFeeSchema }).strict().nullable().optional(),
}).strict();

const filesSchema = z.object({ investorId: uuid, kycFileKeys: z.array(fileKey).max(10) }).strict();
const idSchema = z.object({ investorId: uuid }).strict();
const consentSchema = z.object({ investorId: uuid, given: z.boolean() }).strict();
const tdsSchema = z.object({
  investorId: uuid,
  panStatus: z.enum(INVESTOR_PAN_STATUSES, 'Choose the PAN status'),
  rateBps: z.number().int().min(0).max(10000).nullable(),
  form15Fy: isoDate.nullable(),
  form15FileKey: fileKey.nullable(),
  lowerCert: z.object({ rateBps: z.number().int().min(0).max(10000), from: isoDate, to: isoDate }).strict().nullable(),
}).strict();
const holdSchema = z.object({ investorId: uuid, kind: z.enum(INVESTOR_HOLD_KINDS, 'Choose why'), note }).strict();
const clearSchema = z.object({ holdId: uuid, note }).strict();
const addAccountSchema = z.object({
  investorId: uuid,
  holderName: z.string().trim().min(1).max(120),
  accountNumber: z.string().trim().regex(/^[0-9 ]{6,24}$/, 'Digits only'),
  ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'An IFSC looks like SBIN0001234'),
  bankName: z.string().trim().min(2).max(80),
  proofKind: z.enum(INVESTOR_ACCOUNT_PROOFS, 'Choose the proof'),
  proofFileKey: fileKey,
}).strict();
const accountIdSchema = z.object({ accountId: uuid }).strict();
const retireSchema = z.object({ accountId: uuid, reason: note }).strict();

async function nextRef(tx: DbOrTx): Promise<string> {
  await tx.insert(counters).values({ name: 'investor.ref', nextValue: 1 }).onConflictDoNothing();
  const [r] = await tx.update(counters).set({ nextValue: sql`${counters.nextValue} + 1` }).where(eq(counters.name, 'investor.ref'))
    .returning({ issued: sql<number>`${counters.nextValue} - 1` });
  return `INV${String(r!.issued).padStart(4, '0')}`;
}

type InvestorRow = typeof investors.$inferSelect;

export async function lockInvestor(tx: DbOrTx, actor: Actor, investorId: string, permission: Parameters<typeof can>[1]): Promise<InvestorRow> {
  if (!uuid.safeParse(investorId).success) throw new NotFoundError('This investor was not found.');
  const [v] = await tx.select().from(investors).where(eq(investors.id, investorId)).for('update');
  if (!v || !can(actor, permission, { branchId: v.branchId })) throw new NotFoundError('This investor was not found.');
  return v;
}

/** investors.manage — Investment enters an investor (investors.eligibility must allow the relation and form). */
export async function createInvestor(db: DbOrTx, actor: Actor, input: unknown): Promise<{ investorId: string; ref: string }> {
  const inp = parseInput(createSchema, input);
  assertCan(actor, 'investors.manage', { branchId: inp.branchId });
  const eligible = await getRequiredSetting(db, 'investors.eligibility');
  if (!eligible.relations.includes(inp.relation)) throw new ValidationError('MMGC does not take investments from this kind of person (Settings: who may invest).', { relation: 'Not allowed by the eligibility setting' });
  if (!eligible.forms.includes(inp.form)) throw new ValidationError('MMGC does not take investments in this legal form (Settings: who may invest).', { form: 'Not allowed by the eligibility setting' });
  if ((inp.nomineeName ?? null) === null !== ((inp.nomineeRelation ?? null) === null)) {
    throw new ValidationError('Give the nominee\'s name and relation together.', { nomineeRelation: 'Give both, or neither' });
  }
  if (inp.dateOfBirth && inp.dateOfBirth >= istToday()) throw new ValidationError('The date of birth is in the past.', { dateOfBirth: 'A past date' });
  try {
    return await db.transaction(async (tx) => {
      const ref = await nextRef(tx);
      const pan = inp.pan ? normaliseLookupValue('PAN', inp.pan) : null;
      const [v] = await tx.insert(investors).values({
        ref, fullName: inp.fullName, phone: inp.phone, email: inp.email ?? null, branchId: inp.branchId, relation: inp.relation, form: inp.form,
        dateOfBirth: inp.dateOfBirth ?? null,
        panCiphertext: pan ? encryptSecret(pan, 'investor-pan') : null, panHash: pan ? keyedHash('INVESTOR_PAN', pan) : null, panLast4: pan ? pan.slice(-4) : null,
        panStatus: pan ? 'VALID' : 'NONE',
        nomineeName: inp.nomineeName ?? null, nomineeRelation: inp.nomineeRelation ?? null, nomineePhone: inp.nomineePhone ?? null,
        agent: inp.agent ?? null, createdBy: actor.staffId,
      }).returning({ id: investors.id });
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'investor.created', entityType: 'investor', entityId: v!.id,
        after: { ref, relation: inp.relation, form: inp.form, pan: pan !== null, nominee: Boolean(inp.nomineeName), agent: Boolean(inp.agent) }, ip: actor.ip,
      });
      return { investorId: v!.id, ref };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('An investor with this PAN is already recorded.');
    throw e;
  }
}

/** investors.manage — stores one investor file (KYC, bank proof, Form 15G/15H, certificate) and returns its key. */
export async function storeInvestorFile(db: DbOrTx, s3: S3Client, actor: Actor, input: { investorId: string; file: { bytes: Uint8Array } }): Promise<{ fileKey: string }> {
  if (!can(actor, 'investors.manage') && !can(actor, 'investors.tds')) assertCan(actor, 'investors.manage');
  const v = await lockInvestor(db, actor, input.investorId, can(actor, 'investors.manage') ? 'investors.manage' : 'investors.tds');
  const NOT_ALLOWED = 'Upload a JPEG, PNG, WebP photo or a PDF of at most 10 MB.';
  const { bytes } = input.file;
  if (bytes.byteLength === 0 || bytes.byteLength > 10 * 1024 * 1024) throw new ValidationError(NOT_ALLOWED, { file: NOT_ALLOWED });
  const mime = sniffDocumentMime(bytes);
  if (!mime) throw new ValidationError(NOT_ALLOWED, { file: NOT_ALLOWED });
  const ext = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' } as const)[mime];
  const key = `investors/${v.id}/${randomUUID()}.${ext}`;
  await putObject(s3, filesBucket(), key, mime === 'application/pdf' ? bytes : stripPhotoMetadata(bytes, mime), mime);
  return { fileKey: key };
}

/** investors.manage — the investor's KYC files (replaced whole); Compliance is asked to verify them. */
export async function setInvestorFiles(db: DbOrTx, actor: Actor, input: unknown): Promise<{ investorId: string }> {
  assertCan(actor, 'investors.manage');
  const inp = parseInput(filesSchema, input);
  for (const k of inp.kycFileKeys) if (INVESTOR_FILE_KEY.exec(k)?.[1] !== inp.investorId) throw new ValidationError('Upload the files again (a file does not belong to this investor).');
  return db.transaction(async (tx) => {
    const v = await lockInvestor(tx, actor, inp.investorId, 'investors.manage');
    await tx.update(investors).set({ kycFileKeys: inp.kycFileKeys, version: v.version + 1 }).where(eq(investors.id, v.id));
    if (inp.kycFileKeys.length > 0) {
      await createActionItem(tx, {
        kind: 'funding.investorKycToVerify', assigneeRole: 'COMPLIANCE', branchId: v.branchId, entityType: 'investor', entityId: v.id,
        href: `/investors/${v.id}`, params: { ref: v.ref, name: v.fullName }, dedupeKey: `investor.kycToVerify:${v.id}`,
      });
    }
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'investor.files_set', entityType: 'investor', entityId: v.id, after: { kycFiles: inp.kycFileKeys.length }, ip: actor.ip });
    return { investorId: v.id };
  });
}

/** investors.kyc.verify — Compliance (≠ who entered the investor) verifies the KYC (DV 7.168: files and a nominee). */
export async function verifyInvestorKyc(db: DbOrTx, actor: Actor, input: unknown): Promise<{ investorId: string }> {
  assertCan(actor, 'investors.kyc.verify');
  const inp = parseInput(idSchema, input);
  return db.transaction(async (tx) => {
    const v = await lockInvestor(tx, actor, inp.investorId, 'investors.kyc.verify');
    if (v.kycFileKeys.length === 0) throw new ValidationError('Upload the investor\'s KYC files first (PAN, Aadhaar, bank proof, photo).');
    if (!v.nomineeName) throw new ValidationError('Record the investor\'s nominee first.');
    assertDifferentPeople(v.createdBy, actor.staffId, 'enter an investor and verify their KYC');
    await tx.update(investors).set({ kycVerifiedBy: actor.staffId, kycVerifiedAt: new Date(), version: v.version + 1 }).where(eq(investors.id, v.id));
    await completeActionItemsByDedupeKey(tx, `investor.kycToVerify:${v.id}`, actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'investor.kyc_verified', entityType: 'investor', entityId: v.id, after: { verified: true }, ip: actor.ip });
    return { investorId: v.id };
  });
}

/** investors.manage — the investor's consent to statements on WhatsApp (DV 7.234), recorded and dated; or withdrawn. */
export async function setInvestorConsent(db: DbOrTx, actor: Actor, input: unknown): Promise<{ investorId: string }> {
  assertCan(actor, 'investors.manage');
  const inp = parseInput(consentSchema, input);
  return db.transaction(async (tx) => {
    const v = await lockInvestor(tx, actor, inp.investorId, 'investors.manage');
    await tx.update(investors).set(inp.given ? { whatsappConsentAt: new Date(), whatsappConsentBy: actor.staffId, version: v.version + 1 }
      : { whatsappConsentAt: null, whatsappConsentBy: null, version: v.version + 1 }).where(eq(investors.id, v.id));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'investor.consent', entityType: 'investor', entityId: v.id, before: { given: v.whatsappConsentAt !== null }, after: { given: inp.given }, ip: actor.ip });
    return { investorId: v.id };
  });
}

/** investors.tds — Accounts sets the investor's TDS profile on the CA's advice (PAN status, rate, Form 15G/15H, lower certificate). */
export async function setInvestorTds(db: DbOrTx, actor: Actor, input: unknown): Promise<{ investorId: string }> {
  assertCan(actor, 'investors.tds');
  const inp = parseInput(tdsSchema, input);
  if (inp.form15Fy !== null && financialYearStart(inp.form15Fy) !== inp.form15Fy) throw new ValidationError('Give the first day of the financial year (1 April).', { form15Fy: 'A 1 April date' });
  if ((inp.form15Fy === null) !== (inp.form15FileKey === null)) throw new ValidationError('Upload the Form 15G/15H with its year.', { form15FileKey: 'Upload the form' });
  if (inp.form15FileKey && INVESTOR_FILE_KEY.exec(inp.form15FileKey)?.[1] !== inp.investorId) throw new ValidationError('Upload the form again (the file does not belong to this investor).');
  if (inp.lowerCert && inp.lowerCert.to < inp.lowerCert.from) throw new ValidationError('The certificate ends after it starts.', { lowerCert: 'Check the dates' });
  return db.transaction(async (tx) => {
    const v = await lockInvestor(tx, actor, inp.investorId, 'investors.tds');
    if (inp.panStatus !== 'NONE' && !v.panHash) throw new ValidationError('No PAN is recorded for this investor.', { panStatus: 'No PAN recorded' });
    await tx.update(investors).set({
      panStatus: inp.panStatus, tdsRateBps: inp.rateBps, form15Fy: inp.form15Fy, form15FileKey: inp.form15FileKey,
      lowerCertRateBps: inp.lowerCert?.rateBps ?? null, lowerCertFrom: inp.lowerCert?.from ?? null, lowerCertTo: inp.lowerCert?.to ?? null,
      tdsSetBy: actor.staffId, tdsSetAt: new Date(), version: v.version + 1,
    }).where(eq(investors.id, v.id));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'investor.tds_set', entityType: 'investor', entityId: v.id,
      before: { panStatus: v.panStatus, rateBps: v.tdsRateBps, form15Fy: v.form15Fy, lowerCert: v.lowerCertRateBps },
      after: { panStatus: inp.panStatus, rateBps: inp.rateBps, form15Fy: inp.form15Fy, lowerCert: inp.lowerCert?.rateBps ?? null }, ip: actor.ip,
    });
    return { investorId: v.id };
  });
}

/** investors.hold — holds the investor's payouts (DV 7.216) with a note; one open hold of each kind. */
export async function placeInvestorHold(db: DbOrTx, actor: Actor, input: unknown): Promise<{ holdId: string }> {
  assertCan(actor, 'investors.hold');
  const inp = parseInput(holdSchema, input);
  try {
    return await db.transaction(async (tx) => {
      const v = await lockInvestor(tx, actor, inp.investorId, 'investors.hold');
      const [h] = await tx.insert(investorHolds).values({ investorId: v.id, kind: inp.kind, note: inp.note, placedBy: actor.staffId }).returning({ id: investorHolds.id });
      await recordAudit(tx, { actorStaffId: actor.staffId, action: 'investor.hold_placed', entityType: 'investor', entityId: v.id, after: { kind: inp.kind }, ip: actor.ip });
      return { holdId: h!.id };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('A hold of this kind is already open.');
    throw e;
  }
}

/** investors.hold — someone other than who placed it clears a hold, with a note. A death hold stays (D3 settles it). */
export async function clearInvestorHold(db: DbOrTx, actor: Actor, input: unknown): Promise<{ holdId: string }> {
  assertCan(actor, 'investors.hold');
  const inp = parseInput(clearSchema, input);
  return db.transaction(async (tx) => {
    const [h] = await tx.select().from(investorHolds).where(eq(investorHolds.id, inp.holdId)).for('update');
    if (!h) throw new NotFoundError('This hold was not found.');
    const v = await lockInvestor(tx, actor, h.investorId, 'investors.hold');
    if (h.clearedAt) throw new ConflictError('This hold is already cleared.');
    if (h.kind === 'DEATH') throw new ValidationError('A death hold is cleared when the claim is settled.');
    assertDifferentPeople(h.placedBy, actor.staffId, 'place and clear the same hold');
    await tx.update(investorHolds).set({ clearedBy: actor.staffId, clearedAt: sql`now()` as unknown as Date, clearNote: inp.note }).where(eq(investorHolds.id, h.id));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'investor.hold_cleared', entityType: 'investor', entityId: v.id, after: { kind: h.kind }, ip: actor.ip });
    return { holdId: h.id };
  });
}

/** investors.manage — a payout account, unverified, with its proof (DV 7.175); Accounts is asked to verify it. */
export async function addInvestorAccount(db: DbOrTx, actor: Actor, input: unknown): Promise<{ accountId: string }> {
  assertCan(actor, 'investors.manage');
  const inp = parseInput(addAccountSchema, input);
  if (INVESTOR_FILE_KEY.exec(inp.proofFileKey)?.[1] !== inp.investorId) throw new ValidationError('Upload the proof again (the file does not belong to this investor).');
  const value = normaliseLookupValue('BANK_ACCOUNT', inp.accountNumber);
  try {
    return await db.transaction(async (tx) => {
      const v = await lockInvestor(tx, actor, inp.investorId, 'investors.manage');
      if (v.status !== 'ACTIVE') throw new ValidationError('No account is added for this investor now.');
      const last4 = value.slice(-4);
      const [a] = await tx.insert(investorBankAccounts).values({
        investorId: v.id, holderName: inp.holderName, ciphertext: encryptSecret(value, `investor-account:${v.id}`), lookupHash: keyedHash('INVESTOR_BANK', value),
        last4, ifsc: inp.ifsc, bankName: inp.bankName, proofKind: inp.proofKind, proofFileKey: inp.proofFileKey, addedBy: actor.staffId,
      }).returning({ id: investorBankAccounts.id });
      await createActionItem(tx, {
        kind: 'funding.investorAccountToVerify', assigneeRole: 'ACCOUNTS', branchId: v.branchId, entityType: 'investor_bank_account', entityId: a!.id,
        href: `/investors/${v.id}`, params: { ref: v.ref, name: v.fullName }, dedupeKey: `investor.accountToVerify:${a!.id}`,
      });
      await recordAudit(tx, { actorStaffId: actor.staffId, action: 'investor_account.added', entityType: 'investor_bank_account', entityId: a!.id, after: { investorId: v.id, last4, ifsc: inp.ifsc, proof: inp.proofKind }, ip: actor.ip });
      return { accountId: a!.id };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('This account is already recorded for the investor.');
    throw e;
  }
}

async function lockAccount(tx: DbOrTx, actor: Actor, accountId: string, permission: 'investors.manage' | 'investors.account.verify') {
  const [a] = await tx.select().from(investorBankAccounts).where(eq(investorBankAccounts.id, accountId)).for('update');
  if (!a) throw new NotFoundError('This account was not found.');
  const v = await lockInvestor(tx, actor, a.investorId, permission);
  return { a, v };
}

/**
 * investors.account.verify — Accounts (≠ who added it) verifies a payout account. The investor's earlier verified account
 * is retired at the same time (one live payout account; a change of account is a new one — DV 7.175).
 */
export async function verifyInvestorAccount(db: DbOrTx, actor: Actor, input: unknown): Promise<{ accountId: string }> {
  assertCan(actor, 'investors.account.verify');
  const inp = parseInput(accountIdSchema, input);
  return db.transaction(async (tx) => {
    const { a, v } = await lockAccount(tx, actor, inp.accountId, 'investors.account.verify');
    if (a.retiredAt) throw new ValidationError('This account was retired; it cannot be verified.');
    if (a.verifiedBy) throw new ConflictError('This account is already verified.');
    assertDifferentPeople(a.addedBy, actor.staffId, 'add and verify the same account');
    await tx.update(investorBankAccounts).set({ retiredBy: actor.staffId, retiredAt: new Date(), retireReason: 'Replaced by a newly verified account' })
      .where(and(eq(investorBankAccounts.investorId, v.id), isNull(investorBankAccounts.retiredAt), sql`${investorBankAccounts.verifiedAt} IS NOT NULL`));
    await tx.update(investorBankAccounts).set({ verifiedBy: actor.staffId, verifiedAt: new Date(), version: a.version + 1 }).where(eq(investorBankAccounts.id, a.id));
    await completeActionItemsByDedupeKey(tx, `investor.accountToVerify:${a.id}`, actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'investor_account.verified', entityType: 'investor_bank_account', entityId: a.id, before: { verified: false }, after: { verified: true }, ip: actor.ip });
    return { accountId: a.id };
  });
}

/** investors.manage — retires an account with a reason. */
export async function retireInvestorAccount(db: DbOrTx, actor: Actor, input: unknown): Promise<{ accountId: string }> {
  assertCan(actor, 'investors.manage');
  const inp = parseInput(retireSchema, input);
  return db.transaction(async (tx) => {
    const { a } = await lockAccount(tx, actor, inp.accountId, 'investors.manage');
    if (a.retiredAt) throw new ConflictError('This account is already retired.');
    await tx.update(investorBankAccounts).set({ retiredBy: actor.staffId, retiredAt: new Date(), retireReason: inp.reason, version: a.version + 1 }).where(eq(investorBankAccounts.id, a.id));
    await completeActionItemsByDedupeKey(tx, `investor.accountToVerify:${a.id}`, actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'investor_account.retired', entityType: 'investor_bank_account', entityId: a.id, reason: inp.reason, ip: actor.ip });
    return { accountId: a.id };
  });
}

/** The investor's live verified payout account, or null. */
export async function verifiedPayoutAccount(db: DbOrTx, investorId: string) {
  const [a] = await db.select().from(investorBankAccounts)
    .where(and(eq(investorBankAccounts.investorId, investorId), isNull(investorBankAccounts.retiredAt), sql`${investorBankAccounts.verifiedAt} IS NOT NULL`));
  return a ?? null;
}

// ---------------------------------------------------------------------------------------------------------------- reads

export interface InvestorSummary { id: string; ref: string; fullName: string; relation: InvestorRelation; form: InvestorForm; status: InvestorStatus; kycVerified: boolean; openHolds: number; liveInvestments: number; livePaise: bigint }

/** investors.view — investors (branch-scoped), with what they have invested now. */
export async function listInvestors(db: DbOrTx, actor: Actor, query: { q?: string } = {}): Promise<InvestorSummary[]> {
  assertCan(actor, 'investors.view');
  const q = query.q?.trim();
  const rows = await db.select({
    id: investors.id, ref: investors.ref, fullName: investors.fullName, relation: investors.relation, form: investors.form, status: investors.status, branchId: investors.branchId,
    kycVerified: sql<boolean>`${investors.kycVerifiedAt} IS NOT NULL`,
    openHolds: sql<number>`(SELECT count(*)::int FROM investor_holds h WHERE h.investor_id = "investors"."id" AND h.cleared_at IS NULL)`,
    liveInvestments: sql<number>`(SELECT count(*)::int FROM investments i WHERE i.investor_id = "investors"."id" AND i.status IN ('CONFIRMED', 'MATURED'))`,
    livePaise: sql<string>`(SELECT coalesce(sum(i.amount_paise), 0)::text FROM investments i WHERE i.investor_id = "investors"."id" AND i.status IN ('CONFIRMED', 'MATURED'))`,
  }).from(investors)
    .where(q ? or(ilike(investors.fullName, `%${q}%`), ilike(investors.ref, `%${q}%`)) : undefined).orderBy(asc(investors.ref)).limit(500);
  return rows.filter((r) => can(actor, 'investors.view', { branchId: r.branchId }))
    .map(({ branchId: _b, livePaise, ...r }) => ({ ...r, livePaise: BigInt(livePaise) }));
}

export interface InvestorHoldRow { id: string; kind: InvestorHoldKind; note: string; placedBy: string; placedAt: Date; clearedAt: Date | null; clearNote: string | null }
export interface InvestorAccountRow { id: string; holderName: string; last4: string; ifsc: string; bankName: string; proofKind: string; addedBy: string; verified: boolean; retiredAt: Date | null; retireReason: string | null; addedById: string }

export interface InvestorDetail {
  investor: Omit<InvestorRow, 'panCiphertext' | 'panHash'> & { createdByName: string };
  holds: InvestorHoldRow[];
  accounts: InvestorAccountRow[];
  investments: { id: string; ref: string; amountPaise: bigint; rateBpsPerYear: number; tenureMonths: number; frequency: string; status: string; startDate: string | null; maturityDate: string | null }[];
}

/** investors.view — one investor with holds, payout accounts and investments (the PAN never leaves the DB unmasked). */
export async function getInvestor(db: DbOrTx, actor: Actor, investorId: string): Promise<InvestorDetail> {
  assertCan(actor, 'investors.view');
  if (!uuid.safeParse(investorId).success) throw new NotFoundError('This investor was not found.');
  const [row] = await db.select({ v: investors, createdByName: staff.name }).from(investors).innerJoin(staff, eq(staff.id, investors.createdBy)).where(eq(investors.id, investorId));
  if (!row || !can(actor, 'investors.view', { branchId: row.v.branchId })) throw new NotFoundError('This investor was not found.');
  const { panCiphertext: _c, panHash: _h, ...v } = row.v;
  const placer = staff;
  const [holds, accounts, invs] = await Promise.all([
    db.select({ id: investorHolds.id, kind: investorHolds.kind, note: investorHolds.note, placedBy: placer.name, placedAt: investorHolds.placedAt, clearedAt: investorHolds.clearedAt, clearNote: investorHolds.clearNote })
      .from(investorHolds).innerJoin(placer, eq(placer.id, investorHolds.placedBy)).where(eq(investorHolds.investorId, investorId)).orderBy(desc(investorHolds.placedAt)),
    db.select({ id: investorBankAccounts.id, holderName: investorBankAccounts.holderName, last4: investorBankAccounts.last4, ifsc: investorBankAccounts.ifsc, bankName: investorBankAccounts.bankName,
      proofKind: investorBankAccounts.proofKind, addedBy: staff.name, addedById: investorBankAccounts.addedBy, verified: sql<boolean>`${investorBankAccounts.verifiedAt} IS NOT NULL`,
      retiredAt: investorBankAccounts.retiredAt, retireReason: investorBankAccounts.retireReason })
      .from(investorBankAccounts).innerJoin(staff, eq(staff.id, investorBankAccounts.addedBy)).where(eq(investorBankAccounts.investorId, investorId)).orderBy(desc(investorBankAccounts.createdAt)),
    db.select({ id: investments.id, ref: investments.ref, amountPaise: investments.amountPaise, rateBpsPerYear: investments.rateBpsPerYear, tenureMonths: investments.tenureMonths,
      frequency: investments.frequency, status: investments.status, startDate: investments.startDate, maturityDate: investments.maturityDate })
      .from(investments).where(eq(investments.investorId, investorId)).orderBy(desc(investments.recordedAt)),
  ]);
  return { investor: { ...v, createdByName: row.createdByName }, holds, accounts, investments: invs };
}

export type InvestorFileRef = { investorId: string; kind: 'kyc'; n: number } | { investorId: string; kind: 'form15' } | { investorId: string; kind: 'account'; accountId: string }
  | { investorId: string; kind: 'payout'; payoutId: string }
  | { investorId: string; kind: 'opening'; investmentId: string };

/** investors.view — where one of an investor's files is (NotFound outside the actor's branch scope). */
export async function locateInvestorFile(db: DbOrTx, actor: Actor, ref: InvestorFileRef): Promise<{ s3Key: string; mime: string; fileName: string }> {
  assertCan(actor, 'investors.view');
  if (!uuid.safeParse(ref.investorId).success) throw new NotFoundError('This file was not found.');
  const [v] = await db.select().from(investors).where(eq(investors.id, ref.investorId));
  if (!v || !can(actor, 'investors.view', { branchId: v.branchId })) throw new NotFoundError('This file was not found.');
  let key: string | null = null;
  if (ref.kind === 'kyc') key = v.kycFileKeys[ref.n - 1] ?? null;
  else if (ref.kind === 'form15') key = v.form15FileKey;
  else if (ref.kind === 'opening') {
    if (uuid.safeParse(ref.investmentId).success) {
      const [x] = await db.select({ key: investments.openingFileKey, investorId: investments.investorId }).from(investments).where(eq(investments.id, ref.investmentId));
      key = x?.investorId === v.id ? x.key : null;
    }
  } else if (ref.kind === 'payout') {
    if (uuid.safeParse(ref.payoutId).success) {
      const [p] = await db.select({ key: investorPayouts.proofFileKey, investorId: investorPayouts.investorId }).from(investorPayouts).where(eq(investorPayouts.id, ref.payoutId));
      key = p?.investorId === v.id ? p.key : null;
    }
  } else if (uuid.safeParse(ref.accountId).success) {
    const [a] = await db.select({ key: investorBankAccounts.proofFileKey, investorId: investorBankAccounts.investorId }).from(investorBankAccounts).where(eq(investorBankAccounts.id, ref.accountId));
    key = a?.investorId === v.id ? a.key : null;
  }
  if (!key || !INVESTOR_FILE_KEY.test(key)) throw new NotFoundError('This file was not found.');
  const ext = key.slice(key.lastIndexOf('.') + 1);
  const mime = ({ jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' } as Record<string, string>)[ext] ?? 'application/octet-stream';
  return { s3Key: key, mime, fileName: `${v.ref}-${ref.kind}.${ext}` };
}
