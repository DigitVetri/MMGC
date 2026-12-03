// Stage 7 · A — institutions (banks, NBFCs, pawn brokers), their branches and rate cards (spec §2.2; DV 7.045–7.053).
// The Banker proposes an institution; an MD (≠ the Banker) approves it, and only for a kind of lender pledging.enabled
// allows. Each institution branch is served from one MMGC branch and gets its own INSTITUTION custody location (pledged
// gold sits there — track B). Rate cards are versioned: the Banker proposes, an MD approves or rejects (≠ the Banker);
// the approved version with the highest number in force on a date applies.
import {
  and, asc, custodyLocations, desc, eq, inArray, institutionBranches, institutionRateCards, institutions, lte, branches, isNotNull, staff, type DbOrTx,
} from '@mmgc/db';
import {
  INSTITUTION_FLAGS, INSTITUTION_TYPES, rateCardTermsSchema, type InstitutionFlag, type InstitutionStatus, type InstitutionType, type RateCardTerms,
} from '@mmgc/domain';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, assertDifferentPeople, can, completeActionItemsByDedupeKey, createActionItem,
  getRequiredSetting, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { z } from 'zod';

const uuid = z.uuid();
const reason = z.string().trim().min(3, 'Write a few words').max(1000);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A date');

const proposeSchema = z.object({
  type: z.enum(INSTITUTION_TYPES),
  name: z.string().trim().min(2).max(120),
  registrationNo: z.string().trim().min(2).max(60).nullable().optional(),
}).strict();
const idSchema = z.object({ institutionId: uuid }).strict();
const stopSchema = z.object({ institutionId: uuid, reason }).strict();
const flagSchema = z.object({ institutionId: uuid, flag: z.enum(INSTITUTION_FLAGS), reason }).strict();
const branchSchema = z.object({
  institutionId: uuid,
  name: z.string().trim().min(2).max(60),
  town: z.string().trim().min(2).max(60),
  contactName: z.string().trim().min(2).max(120).nullable().optional(),
  contactPhone: z.string().trim().regex(/^[0-9]{10,12}$/, '10 to 12 digits').nullable().optional(),
  mmgcBranchId: uuid,
}).strict();
const rateCardSchema = z.object({
  branchId: uuid,
  terms: rateCardTermsSchema,
  effectiveFrom: isoDate,
  note: z.string().trim().max(1000).nullable().optional(),
}).strict();
const decideCardSchema = z.object({
  rateCardId: uuid,
  decision: z.enum(['APPROVE', 'REJECT']),
  reason: z.string().trim().max(1000).nullable().optional(),
}).strict();

const isUniqueViolation = (e: unknown) => (e as { code?: string } | null)?.code === '23505' || (e as { cause?: { code?: string } } | null)?.cause?.code === '23505';
const href = (id: string) => `/funding/institutions/${id}`;

async function lockInstitution(tx: DbOrTx, institutionId: string) {
  const [i] = await tx.select().from(institutions).where(eq(institutions.id, institutionId)).for('update');
  if (!i) throw new NotFoundError('This institution was not found.');
  return i;
}

/** institutions.manage — the Banker proposes an institution; the MDs are asked to approve it. */
export async function proposeInstitution(db: DbOrTx, actor: Actor, input: unknown): Promise<{ institutionId: string }> {
  assertCan(actor, 'institutions.manage');
  const inp = parseInput(proposeSchema, input);
  try {
    return await db.transaction(async (tx) => {
      const [i] = await tx.insert(institutions).values({ type: inp.type, name: inp.name, registrationNo: inp.registrationNo ?? null, createdBy: actor.staffId })
        .returning({ id: institutions.id });
      await createActionItem(tx, {
        kind: 'funding.institutionToApprove', assigneeRole: 'MD', entityType: 'institution', entityId: i!.id, href: href(i!.id),
        params: { name: inp.name, type: inp.type }, dedupeKey: `institutions.toApprove:${i!.id}`,
      });
      await recordAudit(tx, { actorStaffId: actor.staffId, action: 'institution.proposed', entityType: 'institution', entityId: i!.id, after: { type: inp.type, name: inp.name }, ip: actor.ip });
      return { institutionId: i!.id };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ValidationError('An institution with this name already exists.', { name: 'Already exists' });
    throw e;
  }
}

/** institutions.approve — an MD (≠ the Banker) approves; only a kind of lender pledging.enabled allows (PDF §17). */
export async function approveInstitution(db: DbOrTx, actor: Actor, input: unknown): Promise<{ institutionId: string }> {
  assertCan(actor, 'institutions.approve');
  const inp = parseInput(idSchema, input);
  const pledging = await getRequiredSetting(db, 'pledging.enabled');
  return db.transaction(async (tx) => {
    const i = await lockInstitution(tx, inp.institutionId);
    if (i.status !== 'PROPOSED') throw new ConflictError('This institution is already decided.');
    if (!pledging.enabled || !pledging.allowedInstitutionTypes.includes(i.type)) {
      throw new ValidationError('Pledging with this kind of lender is not allowed in Settings (Pledging). Change that setting first, on the advisor\'s word.');
    }
    assertDifferentPeople(i.createdBy, actor.staffId, 'propose and approve the same institution');
    await tx.update(institutions).set({ status: 'ACTIVE', approvedBy: actor.staffId, approvedAt: new Date(), version: i.version + 1 }).where(eq(institutions.id, i.id));
    await completeActionItemsByDedupeKey(tx, `institutions.toApprove:${i.id}`, actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'institution.approved', entityType: 'institution', entityId: i.id, before: { status: 'PROPOSED' }, after: { status: 'ACTIVE' }, ip: actor.ip });
    return { institutionId: i.id };
  });
}

/** institutions.stop — the OH or an MD stops new pledges with an institution (DV 7.048); a proposal can be turned down so too. */
export async function stopInstitution(db: DbOrTx, actor: Actor, input: unknown): Promise<{ institutionId: string }> {
  assertCan(actor, 'institutions.stop');
  const inp = parseInput(stopSchema, input);
  return db.transaction(async (tx) => {
    const i = await lockInstitution(tx, inp.institutionId);
    if (i.status === 'STOPPED') throw new ConflictError('This institution is already stopped.');
    await tx.update(institutions).set({ status: 'STOPPED', stoppedBy: actor.staffId, stoppedAt: new Date(), stopReason: inp.reason, version: i.version + 1 })
      .where(eq(institutions.id, i.id));
    await completeActionItemsByDedupeKey(tx, `institutions.toApprove:${i.id}`, actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'institution.stopped', entityType: 'institution', entityId: i.id, before: { status: i.status }, after: { status: 'STOPPED' }, reason: inp.reason, ip: actor.ip });
    return { institutionId: i.id };
  });
}

/** institutions.approve — an MD restarts a stopped (once approved) institution. */
export async function restartInstitution(db: DbOrTx, actor: Actor, input: unknown): Promise<{ institutionId: string }> {
  assertCan(actor, 'institutions.approve');
  const inp = parseInput(stopSchema, input);
  return db.transaction(async (tx) => {
    const i = await lockInstitution(tx, inp.institutionId);
    if (i.status !== 'STOPPED' || !i.approvedBy) throw new ValidationError('Only a stopped institution that was approved can be restarted.');
    await tx.update(institutions).set({ status: 'ACTIVE', stoppedBy: null, stoppedAt: null, stopReason: null, version: i.version + 1 }).where(eq(institutions.id, i.id));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'institution.restarted', entityType: 'institution', entityId: i.id, before: { status: 'STOPPED' }, after: { status: 'ACTIVE' }, reason: inp.reason, ip: actor.ip });
    return { institutionId: i.id };
  });
}

/** institutions.approve — an MD marks an institution preferred, to avoid, or normal (DV 7.047; the optimiser ranks by it). */
export async function flagInstitution(db: DbOrTx, actor: Actor, input: unknown): Promise<{ institutionId: string }> {
  assertCan(actor, 'institutions.approve');
  const inp = parseInput(flagSchema, input);
  return db.transaction(async (tx) => {
    const i = await lockInstitution(tx, inp.institutionId);
    if (i.flag === inp.flag) return { institutionId: i.id };
    await tx.update(institutions).set({ flag: inp.flag, version: i.version + 1 }).where(eq(institutions.id, i.id));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'institution.flagged', entityType: 'institution', entityId: i.id, before: { flag: i.flag }, after: { flag: inp.flag }, reason: inp.reason, ip: actor.ip });
    return { institutionId: i.id };
  });
}

/**
 * institutions.manage — adds a branch of an institution, served from one MMGC branch (DV 7.045), with its INSTITUTION
 * custody location (made in the same transaction; DB).
 */
export async function addInstitutionBranch(db: DbOrTx, actor: Actor, input: unknown): Promise<{ branchId: string; custodyLocationId: string }> {
  const inp = parseInput(branchSchema, input);
  assertCan(actor, 'institutions.manage', { branchId: inp.mmgcBranchId });
  try {
    return await db.transaction(async (tx) => {
      const i = await lockInstitution(tx, inp.institutionId);
      if (i.status === 'STOPPED') throw new ValidationError('This institution is stopped.');
      const [b] = await tx.select({ id: branches.id }).from(branches).where(eq(branches.id, inp.mmgcBranchId));
      if (!b) throw new ValidationError('Choose the MMGC branch that serves it.', { mmgcBranchId: 'Choose a branch' });
      const code = `INST-${crypto.randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()}`;
      const [loc] = await tx.insert(custodyLocations).values({
        branchId: inp.mmgcBranchId, kind: 'INSTITUTION', code, name: `${i.name} · ${inp.name}`.slice(0, 60), createdBy: actor.staffId,
      }).returning({ id: custodyLocations.id });
      const [ib] = await tx.insert(institutionBranches).values({
        institutionId: i.id, name: inp.name, town: inp.town, contactName: inp.contactName ?? null, contactPhone: inp.contactPhone ?? null,
        mmgcBranchId: inp.mmgcBranchId, custodyLocationId: loc!.id, createdBy: actor.staffId,
      }).returning({ id: institutionBranches.id });
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'institution.branch_added', entityType: 'institution_branch', entityId: ib!.id,
        after: { institutionId: i.id, name: inp.name, town: inp.town, mmgcBranchId: inp.mmgcBranchId, custodyLocationId: loc!.id }, ip: actor.ip,
      });
      return { branchId: ib!.id, custodyLocationId: loc!.id };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ValidationError('This institution already has a branch with this name.', { name: 'Already exists' });
    throw e;
  }
}

/** institutions.manage — the Banker proposes the next rate-card version of a branch; the MDs are asked. */
export async function proposeRateCard(db: DbOrTx, actor: Actor, input: unknown): Promise<{ rateCardId: string; version: number }> {
  assertCan(actor, 'institutions.manage');
  const inp = parseInput(rateCardSchema, input);
  return db.transaction(async (tx) => {
    const [b] = await tx.select().from(institutionBranches).where(eq(institutionBranches.id, inp.branchId)).for('update');
    if (!b) throw new NotFoundError('This institution branch was not found.');
    const i = await lockInstitution(tx, b.institutionId);
    const [last] = await tx.select({ v: institutionRateCards.version }).from(institutionRateCards).where(eq(institutionRateCards.branchId, b.id))
      .orderBy(desc(institutionRateCards.version)).limit(1);
    const version = (last?.v ?? 0) + 1;
    const [c] = await tx.insert(institutionRateCards).values({
      branchId: b.id, version, terms: inp.terms, effectiveFrom: inp.effectiveFrom, proposedBy: actor.staffId, note: inp.note ?? null,
    }).returning({ id: institutionRateCards.id });
    await createActionItem(tx, {
      kind: 'funding.rateCardToApprove', assigneeRole: 'MD', entityType: 'institution_rate_card', entityId: c!.id, href: href(i.id),
      params: { name: `${i.name} · ${b.name}`, version }, dedupeKey: `institutions.rateCardToApprove:${c!.id}`,
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'institution.rate_card_proposed', entityType: 'institution_rate_card', entityId: c!.id,
      after: { branchId: b.id, version, effectiveFrom: inp.effectiveFrom }, ip: actor.ip,
    });
    return { rateCardId: c!.id, version };
  });
}

/** institutions.approve — an MD (≠ the Banker) approves or rejects a proposed rate card (once; DV 7.053). */
export async function decideRateCard(db: DbOrTx, actor: Actor, input: unknown): Promise<{ rateCardId: string }> {
  assertCan(actor, 'institutions.approve');
  const inp = parseInput(decideCardSchema, input);
  if (inp.decision === 'REJECT' && (inp.reason ?? '').trim().length < 3) throw new ValidationError('Say why it is rejected.', { reason: 'Write a few words' });
  return db.transaction(async (tx) => {
    const [c] = await tx.select().from(institutionRateCards).where(eq(institutionRateCards.id, inp.rateCardId)).for('update');
    if (!c) throw new NotFoundError('This rate card was not found.');
    if (c.approvedBy || c.rejectedBy) throw new ConflictError('This rate card is already decided.');
    assertDifferentPeople(c.proposedBy, actor.staffId, 'propose and approve the same rate card');
    const now = new Date();
    await tx.update(institutionRateCards).set(inp.decision === 'APPROVE'
      ? { approvedBy: actor.staffId, approvedAt: now }
      : { rejectedBy: actor.staffId, rejectedAt: now, rejectReason: inp.reason!.trim() }).where(eq(institutionRateCards.id, c.id));
    await completeActionItemsByDedupeKey(tx, `institutions.rateCardToApprove:${c.id}`, actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: inp.decision === 'APPROVE' ? 'institution.rate_card_approved' : 'institution.rate_card_rejected',
      entityType: 'institution_rate_card', entityId: c.id, after: { version: c.version }, reason: inp.reason ?? undefined, ip: actor.ip,
    });
    return { rateCardId: c.id };
  });
}

/** The approved rate card in force at a branch on a date (highest approved version with effectiveFrom ≤ date), or null. */
export async function rateCardInForce(db: DbOrTx, institutionBranchId: string, onDate: string): Promise<{ id: string; version: number; terms: RateCardTerms } | null> {
  const [c] = await db.select({ id: institutionRateCards.id, version: institutionRateCards.version, terms: institutionRateCards.terms }).from(institutionRateCards)
    .where(and(eq(institutionRateCards.branchId, institutionBranchId), isNotNull(institutionRateCards.approvedBy), lte(institutionRateCards.effectiveFrom, onDate)))
    .orderBy(desc(institutionRateCards.version)).limit(1);
  return c ? { id: c.id, version: c.version, terms: c.terms as RateCardTerms } : null;
}

// ---------------------------------------------------------------------------------------------------------------- reads

export interface InstitutionSummary {
  id: string; type: InstitutionType; name: string; registrationNo: string | null; status: InstitutionStatus; flag: InstitutionFlag; branchCount: number;
}

/** institutions.view — every institution (they are company-wide), active first. */
export async function listInstitutions(db: DbOrTx, actor: Actor): Promise<InstitutionSummary[]> {
  assertCan(actor, 'institutions.view');
  const [rows, bs] = await Promise.all([
    db.select().from(institutions).orderBy(asc(institutions.name)),
    db.select({ institutionId: institutionBranches.institutionId }).from(institutionBranches),
  ]);
  const order: Record<InstitutionStatus, number> = { ACTIVE: 0, PROPOSED: 1, STOPPED: 2 };
  return rows.map((i) => ({
    id: i.id, type: i.type, name: i.name, registrationNo: i.registrationNo, status: i.status, flag: i.flag,
    branchCount: bs.filter((b) => b.institutionId === i.id).length,
  })).sort((a, b) => order[a.status] - order[b.status]);
}

export interface RateCardView {
  id: string; version: number; terms: RateCardTerms; effectiveFrom: string; note: string | null; proposedBy: string; proposedByName: string;
  state: 'PROPOSED' | 'APPROVED' | 'REJECTED'; decidedByName: string | null; rejectReason: string | null; inForce: boolean;
}
export interface InstitutionDetail extends InstitutionSummary {
  createdBy: string; createdByName: string; approvedByName: string | null; stopReason: string | null;
  branches: { id: string; name: string; town: string; contactName: string | null; contactPhone: string | null; mmgcBranchId: string; mmgcBranchName: string; custodyLocationId: string; rateCards: RateCardView[] }[];
  can: { manage: boolean; approve: boolean; stop: boolean };
}

/** institutions.view — one institution with its branches and every rate-card version. */
export async function getInstitution(db: DbOrTx, actor: Actor, institutionId: string, today: string): Promise<InstitutionDetail> {
  assertCan(actor, 'institutions.view');
  if (!uuid.safeParse(institutionId).success) throw new NotFoundError('This institution was not found.');
  const [i] = await db.select().from(institutions).where(eq(institutions.id, institutionId));
  if (!i) throw new NotFoundError('This institution was not found.');
  const bs = await db.select({ b: institutionBranches, mmgcBranchName: branches.name }).from(institutionBranches)
    .innerJoin(branches, eq(branches.id, institutionBranches.mmgcBranchId)).where(eq(institutionBranches.institutionId, i.id)).orderBy(asc(institutionBranches.name));
  const cards = bs.length === 0 ? [] : await db.select().from(institutionRateCards)
    .where(inArray(institutionRateCards.branchId, bs.map((x) => x.b.id))).orderBy(desc(institutionRateCards.version));
  const people = await db.select({ id: staff.id, name: staff.name }).from(staff);
  const name = (id: string | null) => (id ? people.find((p) => p.id === id)?.name ?? null : null);
  return {
    id: i.id, type: i.type, name: i.name, registrationNo: i.registrationNo, status: i.status, flag: i.flag, branchCount: bs.length,
    createdBy: i.createdBy, createdByName: name(i.createdBy) ?? '', approvedByName: name(i.approvedBy), stopReason: i.stopReason,
    branches: bs.map(({ b, mmgcBranchName }) => {
      const mine = cards.filter((c) => c.branchId === b.id);
      const force = mine.find((c) => c.approvedBy && c.effectiveFrom <= today);
      return {
        id: b.id, name: b.name, town: b.town, contactName: b.contactName, contactPhone: b.contactPhone, mmgcBranchId: b.mmgcBranchId, mmgcBranchName,
        custodyLocationId: b.custodyLocationId,
        rateCards: mine.map((c) => ({
          id: c.id, version: c.version, terms: c.terms as RateCardTerms, effectiveFrom: c.effectiveFrom, note: c.note, proposedBy: c.proposedBy,
          proposedByName: name(c.proposedBy) ?? '', state: c.approvedBy ? 'APPROVED' as const : c.rejectedBy ? 'REJECTED' as const : 'PROPOSED' as const,
          decidedByName: name(c.approvedBy ?? c.rejectedBy), rejectReason: c.rejectReason, inForce: force?.id === c.id,
        })),
      };
    }),
    can: { manage: can(actor, 'institutions.manage'), approve: can(actor, 'institutions.approve'), stop: can(actor, 'institutions.stop') },
  };
}
