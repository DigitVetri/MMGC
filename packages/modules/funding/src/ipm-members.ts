// Stage 7 · A — IPM members (spec §2.1; PDF §2.1; DV 7.020–7.042). The Banker enters a member (PROPOSED) with their KYC
// and agreement; Compliance verifies the KYC (≠ the Banker); the Banker raises an IPM_MEMBER_CHANGE (ADD) with the
// limits and fee; once the chain (ipm.approvals) approves it, the Banker applies it and the member is ACTIVE. Later limit
// or fee changes go the same way; a cut may be made at once by the OH or an MD when ipm.approvals.cutLimit says so. The
// OH or an MD stops a member at once (DV 7.040). KYC and the agreement are checked again every 12 months (DV 7.042).
import { and, asc, counters, customers, desc, eq, ilike, ipmMemberAccounts, ipmMembers, lte, or, requests, sql, staff, type DbOrTx } from '@mmgc/db';
import {
  IPM_REVIEW_MONTHS, ipmFeeSchema, ipmLimitsSchema, isLimitCut, type IpmFee, type IpmLimits, type IpmMemberStatus,
} from '@mmgc/domain';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, assertDifferentPeople, branchScope, can, completeActionItemsByDedupeKey,
  createActionItem, getRequiredSetting, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { closeToCompleteItem, raiseRequest } from '@mmgc/workflow';
import { z } from 'zod';

/** The S3 key of a member's KYC file, agreement or account proof: ipm-members/<memberId>/<uuid>.<ext> (DB CHECK). */
export const IPM_FILE_KEY = /^ipm-members\/([0-9a-f-]{36})\/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$/;

const uuid = z.uuid();
const phone = z.string().trim().regex(/^[6-9][0-9]{9}$/, 'A 10-digit mobile number');
const reason = z.string().trim().min(3, 'Write a few words').max(1000);

const createSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  phone,
  branchId: uuid,
  customerId: uuid.nullable().optional(),
  standInName: z.string().trim().min(2).max(120).nullable().optional(),
  standInPhone: phone.nullable().optional(),
}).strict();

const filesSchema = z.object({
  memberId: uuid,
  kycFileKeys: z.array(z.string().regex(IPM_FILE_KEY, 'Upload the file again')).max(10),
  agreementFileKey: z.string().regex(IPM_FILE_KEY, 'Upload the file again').nullable(),
}).strict();

const changeSchema = z.object({
  memberId: uuid,
  limits: ipmLimitsSchema,
  fee: ipmFeeSchema,
  reason,
}).strict();

const stopSchema = z.object({ memberId: uuid, reason }).strict();
const memberIdSchema = z.object({ memberId: uuid }).strict();
const applySchema = z.object({ requestId: uuid }).strict();

const addMonths = (iso: string, months: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
};
const istToday = (now = new Date()) => new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);

async function nextRef(tx: DbOrTx): Promise<string> {
  await tx.insert(counters).values({ name: 'ipm.ref', nextValue: 1 }).onConflictDoNothing();
  const [r] = await tx.update(counters).set({ nextValue: sql`${counters.nextValue} + 1` }).where(eq(counters.name, 'ipm.ref'))
    .returning({ issued: sql<number>`${counters.nextValue} - 1` });
  return `IPM${String(r!.issued).padStart(4, '0')}`;
}

type MemberRow = typeof ipmMembers.$inferSelect;

async function lockMember(tx: DbOrTx, actor: Actor, memberId: string, permission: Parameters<typeof can>[1]): Promise<MemberRow> {
  const [m] = await tx.select().from(ipmMembers).where(eq(ipmMembers.id, memberId)).for('update');
  if (!m || !can(actor, permission, { branchId: m.branchId })) throw new NotFoundError('This IPM member was not found.');
  return m;
}

const limitsOf = (m: MemberRow): IpmLimits | null => (m.outstandingCapPaise === null || m.perInstitutionCapPaise === null ? null
  : { outstandingCapPaise: m.outstandingCapPaise.toString(), perInstitutionCapPaise: m.perInstitutionCapPaise.toString() });

/** ipm.manage — the Banker enters a member: PROPOSED, without limits or fee (those come with the approved ADD request). */
export async function createIpmMember(db: DbOrTx, actor: Actor, input: unknown): Promise<{ memberId: string; ref: string }> {
  const inp = parseInput(createSchema, input);
  assertCan(actor, 'ipm.manage', { branchId: inp.branchId });
  if ((inp.standInName ?? null) === null !== ((inp.standInPhone ?? null) === null)) {
    throw new ValidationError('Give both the stand-in\'s name and phone, or neither.', { standInPhone: 'Give both, or neither' });
  }
  return db.transaction(async (tx) => {
    if (inp.customerId) {
      const [c] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, inp.customerId));
      if (!c) throw new ValidationError('This customer was not found.', { customerId: 'Choose a customer' });
    }
    const ref = await nextRef(tx);
    const [m] = await tx.insert(ipmMembers).values({
      ref, fullName: inp.fullName, phone: inp.phone, branchId: inp.branchId, customerId: inp.customerId ?? null,
      standInName: inp.standInName ?? null, standInPhone: inp.standInPhone ?? null, createdBy: actor.staffId,
    }).returning({ id: ipmMembers.id });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'ipm_member.created', entityType: 'ipm_member', entityId: m!.id,
      after: { ref, branchId: inp.branchId, customerLinked: Boolean(inp.customerId) }, ip: actor.ip,
    });
    return { memberId: m!.id, ref };
  });
}

/**
 * ipm.manage — the member's KYC files and signed agreement (replaced whole). New files mean the KYC is checked again:
 * Compliance is asked (the earlier verification stays on record until then).
 */
export async function setIpmMemberFiles(db: DbOrTx, actor: Actor, input: unknown): Promise<{ memberId: string }> {
  assertCan(actor, 'ipm.manage');
  const inp = parseInput(filesSchema, input);
  for (const k of [...inp.kycFileKeys, ...(inp.agreementFileKey ? [inp.agreementFileKey] : [])]) {
    if (IPM_FILE_KEY.exec(k)?.[1] !== inp.memberId) throw new ValidationError('Upload the files again (a file does not belong to this member).');
  }
  return db.transaction(async (tx) => {
    const m = await lockMember(tx, actor, inp.memberId, 'ipm.manage');
    await tx.update(ipmMembers).set({ kycFileKeys: inp.kycFileKeys, agreementFileKey: inp.agreementFileKey, version: m.version + 1 }).where(eq(ipmMembers.id, m.id));
    if (inp.kycFileKeys.length > 0 && inp.agreementFileKey) {
      await createActionItem(tx, {
        kind: 'funding.ipmKycToVerify', assigneeRole: 'COMPLIANCE', branchId: m.branchId, entityType: 'ipm_member', entityId: m.id,
        href: `/funding/ipm-members/${m.id}`, params: { ref: m.ref, name: m.fullName }, dedupeKey: `ipm.kycToVerify:${m.id}`,
      });
    }
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'ipm_member.files_set', entityType: 'ipm_member', entityId: m.id,
      after: { kycFiles: inp.kycFileKeys.length, agreement: inp.agreementFileKey !== null }, ip: actor.ip,
    });
    return { memberId: m.id };
  });
}

/** ipm.kyc.verify — Compliance (≠ who entered the member) checks the KYC and agreement; the next check is due in 12 months. */
export async function verifyIpmMemberKyc(db: DbOrTx, actor: Actor, input: unknown): Promise<{ memberId: string; reviewDueOn: string }> {
  assertCan(actor, 'ipm.kyc.verify');
  const inp = parseInput(memberIdSchema, input);
  return db.transaction(async (tx) => {
    const m = await lockMember(tx, actor, inp.memberId, 'ipm.kyc.verify');
    if (m.kycFileKeys.length === 0 || !m.agreementFileKey) throw new ValidationError('Upload the member\'s KYC files and signed agreement first.');
    assertDifferentPeople(m.createdBy, actor.staffId, 'enter a member and verify their KYC');
    const today = istToday();
    const reviewDueOn = addMonths(today, IPM_REVIEW_MONTHS);
    await tx.update(ipmMembers).set({ kycVerifiedBy: actor.staffId, kycVerifiedAt: new Date(), reviewDueOn, version: m.version + 1 }).where(eq(ipmMembers.id, m.id));
    await completeActionItemsByDedupeKey(tx, `ipm.kycToVerify:${m.id}`, actor.staffId);
    await completeActionItemsByDedupeKey(tx, `ipm.reviewDue:${m.id}`, actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'ipm_member.kyc_verified', entityType: 'ipm_member', entityId: m.id, after: { reviewDueOn }, ip: actor.ip,
    });
    return { memberId: m.id, reviewDueOn };
  });
}

/**
 * ipm.manage — raises an IPM_MEMBER_CHANGE: ADD for a proposed member (KYC verified first), CHANGE for an active or
 * stopped one. The request amount is the total limit (the chain reads ipm.approvals). One open request per member.
 */
export async function raiseIpmMemberChange(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string }> {
  assertCan(actor, 'ipm.manage');
  const inp = parseInput(changeSchema, input);
  return db.transaction(async (tx) => {
    const m = await lockMember(tx, actor, inp.memberId, 'ipm.manage');
    if (!m.kycVerifiedBy) throw new ValidationError('Compliance must verify this member\'s KYC and agreement first.');
    const [open] = await tx.select({ ref: requests.ref }).from(requests)
      .where(and(eq(requests.type, 'IPM_MEMBER_CHANGE'), eq(requests.subjectId, m.id), sql`${requests.status} IN ('PENDING', 'RETURNED')`));
    if (open) throw new ConflictError(`Request ${open.ref} for this member is still open. Finish or cancel it first.`);
    const kind = m.status === 'PROPOSED' ? 'ADD' : 'CHANGE';
    const r = await raiseRequest(tx, actor, {
      type: 'IPM_MEMBER_CHANGE', subject: { type: 'IPM_MEMBER', id: m.id }, amountPaise: inp.limits.outstandingCapPaise,
      data: { memberId: m.id, kind, limits: inp.limits, fee: inp.fee, reason: inp.reason },
    });
    return { requestId: r.requestId, ref: r.ref };
  });
}

/**
 * ipm.manage — applies an approved IPM_MEMBER_CHANGE (the SERVICE completion): the member gets exactly its limits and fee;
 * an ADD makes the member ACTIVE (KYC verified); a CHANGE on a stopped member restarts them. Closes the to-do.
 */
export async function applyIpmMemberChange(db: DbOrTx, actor: Actor, input: unknown): Promise<{ memberId: string }> {
  assertCan(actor, 'ipm.manage');
  const inp = parseInput(applySchema, input);
  return db.transaction(async (tx) => {
    const [r] = await tx.select().from(requests).where(and(eq(requests.id, inp.requestId), eq(requests.type, 'IPM_MEMBER_CHANGE')));
    if (!r || !r.subjectId) throw new NotFoundError('This request was not found.');
    if (r.status !== 'COMPLETED') throw new ValidationError('This request is not approved.');
    if (r.withdrawnAt) throw new ValidationError('This approval was withdrawn. Raise a new request if it is still needed.');
    const m = await lockMember(tx, actor, r.subjectId, 'ipm.manage');
    if (m.lastChangeRequestId === r.id) throw new ConflictError('This change is already applied.');
    const d = r.data as { kind: 'ADD' | 'CHANGE'; limits: IpmLimits; fee: IpmFee };
    if (d.kind === 'ADD' && m.status !== 'PROPOSED') throw new ConflictError('This member is already added.');
    if (!m.kycVerifiedBy) throw new ValidationError('Compliance must verify this member\'s KYC and agreement first.');
    const status: IpmMemberStatus = m.status === 'STOPPED' ? 'ACTIVE' : d.kind === 'ADD' ? 'ACTIVE' : m.status;
    await tx.update(ipmMembers).set({
      outstandingCapPaise: BigInt(d.limits.outstandingCapPaise), perInstitutionCapPaise: BigInt(d.limits.perInstitutionCapPaise), fee: d.fee,
      lastChangeRequestId: r.id, status, ...(m.status === 'STOPPED' ? { stoppedBy: null, stoppedAt: null, stopReason: null } : {}),
      version: m.version + 1,
    }).where(eq(ipmMembers.id, m.id));
    await closeToCompleteItem(tx, r.id, actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'ipm_member.change_applied', entityType: 'ipm_member', entityId: m.id,
      before: { status: m.status, limits: limitsOf(m), fee: m.fee }, after: { status, limits: d.limits, fee: d.fee, request: r.ref }, ip: actor.ip,
    });
    return { memberId: m.id };
  });
}

/**
 * ipm.stop — the OH or an MD cuts an active member's limits at once (fee unchanged), when ipm.approvals.cutLimit is
 * IMMEDIATE_BY_OH_OR_MD; otherwise a cut is raised as a change like any other.
 */
export async function cutIpmMemberLimits(db: DbOrTx, actor: Actor, input: unknown): Promise<{ memberId: string }> {
  assertCan(actor, 'ipm.stop');
  const inp = parseInput(z.object({ memberId: uuid, limits: ipmLimitsSchema, reason }).strict(), input);
  const rules = await getRequiredSetting(db, 'ipm.approvals');
  if (rules.cutLimit !== 'IMMEDIATE_BY_OH_OR_MD') throw new ValidationError('A limit cut goes through the same approval as a raise (Settings: IPM approvals). Ask the Banker to raise a change.');
  return db.transaction(async (tx) => {
    const m = await lockMember(tx, actor, inp.memberId, 'ipm.stop');
    if (m.status !== 'ACTIVE') throw new ValidationError('Only an active member\'s limits can be cut.');
    const before = limitsOf(m);
    const fee = (m.fee ?? { type: 'NONE' }) as IpmFee;
    if (!isLimitCut(before, inp.limits, fee, fee) || JSON.stringify(before) === JSON.stringify(inp.limits)) {
      throw new ValidationError('Both limits must be the same or lower, and at least one lower.', { outstandingCapPaise: 'Lower than now' });
    }
    await tx.update(ipmMembers).set({
      outstandingCapPaise: BigInt(inp.limits.outstandingCapPaise), perInstitutionCapPaise: BigInt(inp.limits.perInstitutionCapPaise), version: m.version + 1,
    }).where(eq(ipmMembers.id, m.id));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'ipm_member.limits_cut', entityType: 'ipm_member', entityId: m.id,
      before: { limits: before }, after: { limits: inp.limits }, reason: inp.reason, ip: actor.ip,
    });
    return { memberId: m.id };
  });
}

/** ipm.stop — the OH or an MD stops a member at once (no new pledges in their name; DV 7.040). Restarting needs an approved change. */
export async function stopIpmMember(db: DbOrTx, actor: Actor, input: unknown): Promise<{ memberId: string }> {
  assertCan(actor, 'ipm.stop');
  const inp = parseInput(stopSchema, input);
  return db.transaction(async (tx) => {
    const m = await lockMember(tx, actor, inp.memberId, 'ipm.stop');
    if (m.status === 'STOPPED') throw new ConflictError('This member is already stopped.');
    await tx.update(ipmMembers).set({ status: 'STOPPED', stoppedBy: actor.staffId, stoppedAt: new Date(), stopReason: inp.reason, version: m.version + 1 })
      .where(eq(ipmMembers.id, m.id));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'ipm_member.stopped', entityType: 'ipm_member', entityId: m.id,
      before: { status: m.status }, after: { status: 'STOPPED' }, reason: inp.reason, ip: actor.ip,
    });
    return { memberId: m.id };
  });
}

/** Daily: a member whose yearly KYC / agreement check is due (or overdue) gets a to-do for Compliance (DV 7.042). */
export async function raiseIpmReviewDueItems(db: DbOrTx, now = new Date()): Promise<number> {
  const due = await db.select({ id: ipmMembers.id, ref: ipmMembers.ref, name: ipmMembers.fullName, branchId: ipmMembers.branchId, on: ipmMembers.reviewDueOn })
    .from(ipmMembers).where(and(sql`${ipmMembers.status} <> 'STOPPED'`, lte(ipmMembers.reviewDueOn, istToday(now))));
  let n = 0;
  for (const m of due) {
    const made = await createActionItem(db, {
      kind: 'funding.ipmReviewDue', assigneeRole: 'COMPLIANCE', branchId: m.branchId, entityType: 'ipm_member', entityId: m.id,
      href: `/funding/ipm-members/${m.id}`, params: { ref: m.ref, name: m.name, date: m.on }, dedupeKey: `ipm.reviewDue:${m.id}`,
    });
    if (made) n++;
  }
  return n;
}

// ---------------------------------------------------------------------------------------------------------------- reads

export interface IpmMemberSummary {
  id: string; ref: string; fullName: string; phone: string; branchId: string; status: IpmMemberStatus;
  outstandingCapPaise: bigint | null; perInstitutionCapPaise: bigint | null; kycVerified: boolean; reviewDueOn: string | null;
}

/** ipm.view — members in the actor's branch scope, newest first (search by name, ref or phone). */
export async function listIpmMembers(db: DbOrTx, actor: Actor, query: { q?: string; status?: IpmMemberStatus } = {}): Promise<IpmMemberSummary[]> {
  assertCan(actor, 'ipm.view');
  const scope = branchScope(actor, 'ipm.view');
  const q = query.q?.trim();
  const rows = await db.select().from(ipmMembers).where(and(
    scope ? eq(ipmMembers.branchId, scope) : undefined,
    query.status ? eq(ipmMembers.status, query.status) : undefined,
    q ? or(ilike(ipmMembers.fullName, `%${q}%`), ilike(ipmMembers.ref, `%${q}%`), eq(ipmMembers.phone, q)) : undefined,
  )).orderBy(desc(ipmMembers.createdAt)).limit(500);
  return rows.map((m) => ({
    id: m.id, ref: m.ref, fullName: m.fullName, phone: m.phone, branchId: m.branchId, status: m.status,
    outstandingCapPaise: m.outstandingCapPaise, perInstitutionCapPaise: m.perInstitutionCapPaise, kycVerified: m.kycVerifiedBy !== null, reviewDueOn: m.reviewDueOn,
  }));
}

export interface IpmMemberDetail extends IpmMemberSummary {
  customerId: string | null; customerName: string | null; standInName: string | null; standInPhone: string | null;
  kycFileKeys: string[]; agreementFileKey: string | null; kycVerifiedByName: string | null; kycVerifiedAt: Date | null;
  fee: IpmFee | null; createdBy: string; createdByName: string; stoppedAt: Date | null; stopReason: string | null;
  requests: { id: string; ref: string; status: string; raisedAt: Date; kind: string; applied: boolean }[];
  accounts: { id: string; holderName: string; masked: string; bankName: string; ifsc: string; verified: boolean; retired: boolean; addedBy: string }[];
  can: { manage: boolean; stop: boolean; verifyKyc: boolean; verifyAccount: boolean };
}

/** ipm.view — one member with their requests and bank accounts (masked). */
export async function getIpmMember(db: DbOrTx, actor: Actor, memberId: string): Promise<IpmMemberDetail> {
  assertCan(actor, 'ipm.view');
  if (!uuid.safeParse(memberId).success) throw new NotFoundError('This IPM member was not found.');
  const [m] = await db.select().from(ipmMembers).where(eq(ipmMembers.id, memberId));
  if (!m || !can(actor, 'ipm.view', { branchId: m.branchId })) throw new NotFoundError('This IPM member was not found.');
  const [names, cust, reqs, accts] = await Promise.all([
    db.select({ id: staff.id, name: staff.name }).from(staff).where(or(eq(staff.id, m.createdBy), m.kycVerifiedBy ? eq(staff.id, m.kycVerifiedBy) : undefined)),
    m.customerId ? db.select({ name: customers.fullName }).from(customers).where(eq(customers.id, m.customerId)) : Promise.resolve([]),
    db.select({ id: requests.id, ref: requests.ref, status: requests.status, raisedAt: requests.raisedAt, data: requests.data }).from(requests)
      .where(and(eq(requests.type, 'IPM_MEMBER_CHANGE'), eq(requests.subjectId, m.id))).orderBy(desc(requests.raisedAt)),
    db.select().from(ipmMemberAccounts).where(eq(ipmMemberAccounts.memberId, m.id)).orderBy(asc(ipmMemberAccounts.createdAt)),
  ]);
  const name = (id: string | null) => names.find((s) => s.id === id)?.name ?? null;
  return {
    id: m.id, ref: m.ref, fullName: m.fullName, phone: m.phone, branchId: m.branchId, status: m.status,
    outstandingCapPaise: m.outstandingCapPaise, perInstitutionCapPaise: m.perInstitutionCapPaise, kycVerified: m.kycVerifiedBy !== null, reviewDueOn: m.reviewDueOn,
    customerId: m.customerId, customerName: cust[0]?.name ?? null, standInName: m.standInName, standInPhone: m.standInPhone,
    kycFileKeys: m.kycFileKeys, agreementFileKey: m.agreementFileKey, kycVerifiedByName: name(m.kycVerifiedBy), kycVerifiedAt: m.kycVerifiedAt,
    fee: m.fee as IpmFee | null, createdBy: m.createdBy, createdByName: name(m.createdBy) ?? '', stoppedAt: m.stoppedAt, stopReason: m.stopReason,
    requests: reqs.map((r) => ({ id: r.id, ref: r.ref, status: r.status, raisedAt: r.raisedAt, kind: String((r.data as { kind?: string }).kind ?? ''), applied: r.id === m.lastChangeRequestId })),
    accounts: accts.map((a) => ({
      id: a.id, holderName: a.holderName, masked: `•••• ${a.last4}`, bankName: a.bankName, ifsc: a.ifsc,
      verified: a.verifiedBy !== null, retired: a.retiredAt !== null, addedBy: a.addedBy,
    })),
    can: {
      manage: can(actor, 'ipm.manage', { branchId: m.branchId }), stop: can(actor, 'ipm.stop', { branchId: m.branchId }),
      verifyKyc: can(actor, 'ipm.kyc.verify', { branchId: m.branchId }), verifyAccount: can(actor, 'ipm.account.verify', { branchId: m.branchId }),
    },
  };
}
