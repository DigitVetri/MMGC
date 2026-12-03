// Owner: Stage 4 track D. What the insurance screen reads (insurance.view): the policies with the names of what they
// cover, the latest check per coverage, the recent history, and (for the MD's form) the counters / lockers to choose.
import { and, desc, eq, gte, insuranceChecks, insurancePolicies, staff, type DbOrTx } from '@mmgc/db';
import { todayIST, type InsuranceCheckStatus, type InsuranceCheckTrigger, type InsuranceScope } from '@mmgc/domain';
import { assertCan, can, listBranches, type Actor } from '@mmgc/platform';
import type { CoverageLabelParts } from './d-insurance-core';
import { scopeLocations } from './d-position-data';
import { listPolicies } from './insurance';
import type { PolicyRow } from './types';

export interface PolicyView extends PolicyRow {
  branchName: string | null;
  locationLabels: string[];
  replacesPolicyId: string | null;
  withdrawReason: string | null;
  withdrawnAt: Date | null;
  createdByName: string | null;
}

export interface CheckView {
  id: string;
  checkDate: string;
  checkedAt: Date;
  scope: InsuranceScope;
  coverageKey: string;
  /** The English label stored with the row (fallback); the screen translates `labelParts` when the row has them. */
  label: string;
  labelParts: CoverageLabelParts | null;
  trigger: InsuranceCheckTrigger;
  triggerRef: string | null;
  heldNetMg: number;
  heldValuePaise: bigint | null;
  /** The valued part stored with the row (a lower bound when some lots had no value); null for older rows. */
  valuedPaise: bigint | null;
  unvaluedLots: number;
  coverPaise: bigint | null;
  rateDate: string | null;
  status: InsuranceCheckStatus;
  valuationBasis: string | null;
  earlyWarning: boolean;
  coveredUntil: string | null;
  unvalued: Record<string, number>;
}

export interface InsuranceOverview {
  policies: PolicyView[];
  /** The latest daily check (one row per coverage), plus pickup checks since. */
  latest: CheckView[];
  latestDate: string | null;
  /** The last 30 days, newest first. */
  history: CheckView[];
  /** For the MD's form: active counters / lockers and the branches. */
  locations: { id: string; branchId: string; label: string }[];
  branches: { id: string; name: string }[];
  canManage: boolean;
}

const LABEL_KINDS = new Set(['TRANSIT_ALL', 'TRANSIT_BRANCH', 'LOCATIONS']);
/** The stored label parts when they have the expected shape (older rows have none). */
const labelPartsOf = (v: unknown): CoverageLabelParts | null => {
  if (typeof v !== 'object' || v === null || !LABEL_KINDS.has((v as { kind?: unknown }).kind as string)) return null;
  const p = v as CoverageLabelParts;
  if (p.kind === 'LOCATIONS' && !(Array.isArray(p.names) && p.names.every((n) => n === null || typeof n === 'string'))) return null;
  if (p.kind === 'TRANSIT_BRANCH' && !(p.branch === null || typeof p.branch === 'string')) return null;
  return p;
};

const toView = (r: typeof insuranceChecks.$inferSelect): CheckView => {
  const d = (r.details ?? {}) as Record<string, unknown>;
  return {
    id: r.id, checkDate: r.checkDate, checkedAt: r.checkedAt, scope: r.scope, coverageKey: r.coverageKey, label: typeof d.label === 'string' ? d.label : r.coverageKey,
    labelParts: labelPartsOf(d.labelParts), valuedPaise: typeof d.valuedPaise === 'string' && /^\d+$/.test(d.valuedPaise) ? BigInt(d.valuedPaise) : null,
    unvaluedLots: typeof d.unvaluedLots === 'number' && Number.isSafeInteger(d.unvaluedLots) ? d.unvaluedLots : 0,
    trigger: r.triggerKind, triggerRef: r.triggerRef, heldNetMg: r.heldNetMg, heldValuePaise: r.heldValuePaise, coverPaise: r.coverPaise, rateDate: r.rateDate,
    status: r.status, valuationBasis: r.valuationBasis, earlyWarning: d.earlyWarning === true, coveredUntil: typeof d.coveredUntil === 'string' ? d.coveredUntil : null,
    unvalued: (typeof d.unvalued === 'object' && d.unvalued !== null ? d.unvalued : {}) as Record<string, number>,
  };
};

const daysBefore = (iso: string, n: number) => new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10) - n)).toISOString().slice(0, 10);

/** insurance.view — everything the insurance screen shows. */
export async function insuranceOverview(db: DbOrTx, actor: Actor, today: string = todayIST()): Promise<InsuranceOverview> {
  assertCan(actor, 'insurance.view');
  // One query after another, never Promise.all: inside a transaction `db` is one connection (see custodySettings).
  const rows = await listPolicies(db, actor);
  const extra = await db.select({
    id: insurancePolicies.id, replacesPolicyId: insurancePolicies.replacesPolicyId, withdrawReason: insurancePolicies.withdrawReason,
    withdrawnAt: insurancePolicies.withdrawnAt, createdByName: staff.name,
  }).from(insurancePolicies).leftJoin(staff, eq(staff.id, insurancePolicies.createdBy));
  const locations = await scopeLocations(db, null);
  const branches = await listBranches(db);
  const checks = await db.select().from(insuranceChecks).where(gte(insuranceChecks.checkDate, daysBefore(today, 30)))
    .orderBy(desc(insuranceChecks.checkDate), desc(insuranceChecks.checkedAt)).limit(500);
  const extraOf = new Map(extra.map((e) => [e.id, e]));
  const labelOf = new Map(locations.map((l) => [l.id, l.label]));
  const branchName = new Map(branches.map((b) => [b.id, b.name]));
  const policies: PolicyView[] = rows.map((p) => ({
    ...p, branchName: p.branchId ? branchName.get(p.branchId) ?? null : null,
    locationLabels: (p.locationIds ?? []).map((id) => labelOf.get(id) ?? '—'),
    replacesPolicyId: extraOf.get(p.id)?.replacesPolicyId ?? null, withdrawReason: extraOf.get(p.id)?.withdrawReason ?? null,
    withdrawnAt: extraOf.get(p.id)?.withdrawnAt ?? null, createdByName: extraOf.get(p.id)?.createdByName ?? null,
  }));
  const history = checks.map(toView);
  const latestDate = history.find((c) => c.trigger === 'DAILY')?.checkDate ?? null;
  const latest = latestDate
    ? history.filter((c) => (c.trigger === 'DAILY' && c.checkDate === latestDate) || (c.trigger === 'PICKUP' && c.checkDate >= latestDate))
    : history.filter((c) => c.trigger === 'PICKUP');
  return {
    policies, latest, latestDate, history,
    locations: locations.filter((l) => l.active).map((l) => ({ id: l.id, branchId: l.branchId, label: l.label })),
    branches: branches.filter((b) => b.active).map((b) => ({ id: b.id, name: b.name })),
    canManage: can(actor, 'insurance.manage'),
  };
}

/** The replaced policy's stored document key (an edit keeps it). Only for the save action of the MD. */
export async function policyFileKeyForEdit(db: DbOrTx, actor: Actor, policyId: string): Promise<string | null> {
  assertCan(actor, 'insurance.manage');
  const [p] = await db.select({ fileKey: insurancePolicies.fileKey }).from(insurancePolicies)
    .where(and(eq(insurancePolicies.id, policyId), eq(insurancePolicies.status, 'ACTIVE')));
  return p?.fileKey ?? null;
}
