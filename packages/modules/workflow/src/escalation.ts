// Owner: 3a track C (Workflow engine). Replace the body, keep the signature.
import { and, asc, customers, eq, ipmMembers, lt, lte, requestHistory, requests, sql, staff, type Db, type DbOrTx } from '@mmgc/db';
import type { Department, Role } from '@mmgc/domain';
import {
  SettingNotSetError, SettingUnreadableError, completeActionItemsByDedupeKey, createActionItem, getRequiredSetting, getSetting, toAuditJson,
} from '@mmgc/platform';
import { getChain } from './chains';
import { escalationTarget, stepParams, stepPendingKey } from './engine';
import { stepAudience } from './two-person';
import type { EscalationResult } from './types';

const BLOCKED_KEY = 'workflow.escalationBlocked';
const LEVEL_NAMES = { 1: 'PERSON', 2: 'DEPARTMENT_HEAD', 3: 'OH' } as const;

/** Another run escalated this step first: roll back the items this transaction created. */
class LostRace extends Error {}

/** org.roleDepartments, or null while an MD has not set it (or it no longer reads) — then level 2 is blocked. */
async function roleDepartments(db: DbOrTx): Promise<Partial<Record<Role, Department>> | null> {
  try {
    return await getRequiredSetting(db, 'org.roleDepartments');
  } catch (e) {
    if (e instanceof SettingNotSetError || e instanceof SettingUnreadableError) return null;
    throw e;
  }
}

/** Active department heads of `department`, those of the request's branch first (all of them when none there). */
async function departmentHeads(db: DbOrTx, department: Department, branchId: string): Promise<string[]> {
  const heads = await db
    .select({ id: staff.id, branchId: staff.branchId })
    .from(staff)
    .where(and(eq(staff.department, department), eq(staff.isDepartmentHead, true), eq(staff.active, true)))
    .orderBy(asc(staff.name));
  const local = heads.filter((h) => h.branchId === branchId);
  return (local.length ? local : heads).map((h) => h.id);
}

/**
 * Worker job, every minute (Asia/Kolkata schedules; job name 'workflow.escalate'): for PENDING requests, thresholds
 * are hours after sla_due_at per level (setting workflow.escalation): ≥ personAfterHours → 1 reminds the assignee
 * (action item `workflow.stepOverdue`); ≥ departmentHeadAfterHours → 2: the department head (staff.is_department_head)
 * of the department setting org.roleDepartments gives the assignee role (`workflow.escalated`); ≥ ohAfterHours → 3:
 * the OH of the request's branch. org.roleDepartments is required with no default (getRequiredSetting): while it is
 * not set, or lacks the role, level 2 is not reached — the step is counted `blocked` and MDs get one action item
 * `workflow.escalationBlocked` (dedupeKey `workflow.escalationBlocked`) — and level 3 still happens on time.
 * History ESCALATED (actor null), escalated_at. Idempotent per level (dedupeKey). requests.step_started_at marks when
 * the current step began (for SLA reports and Stage 7 staff-time costs).
 *
 * Escalation notifies; it does not move the step (only people with the step's permission decide it, and an OH can
 * reassign it). It never bumps requests.version, so an approver's open screen does not go stale.
 */
export async function escalateOverdue(db: Db, now: Date = new Date()): Promise<EscalationResult> {
  const th = await getSetting(db, 'workflow.escalation');
  const depts = await roleDepartments(db);
  const firstDue = new Date(now.getTime() - th.personAfterHours * 3_600_000);
  const due = await db
    .select({ id: requests.id })
    .from(requests)
    .where(and(eq(requests.status, 'PENDING'), lte(requests.slaDueAt, firstDue), lt(requests.escalationLevel, 3)))
    .orderBy(asc(requests.slaDueAt));
  const result: EscalationResult = { reminded: 0, escalated: 0, blocked: 0 };
  /** Rows another transaction held (or escalated first): their blocked state is unknown this run. */
  let skipped = 0;
  for (const { id } of due) {
    const r1 = await db.transaction(async (tx) => {
      const out = { reminded: 0, escalated: 0, blocked: 0, skipped: 0 };
      const [r] = await tx.select().from(requests).where(eq(requests.id, id)).for('update', { skipLocked: true });
      if (!r) return { ...out, skipped: 1 };
      if (r.status !== 'PENDING' || !r.slaDueAt || !r.currentStep) return out;
      const target = escalationTarget(r.slaDueAt, now, th);
      if (target <= r.escalationLevel) return out;
      const chain = (await getChain(tx, r.type, r.chainVersion)).definition;
      const step = chain.steps.find((s) => s.code === r.currentStep);
      if (!step) return out;
      const role: Role = r.assigneeRole ?? step.assigneeRole;
      const key = stepPendingKey(r.id, r.round, step.code);
      const [c] = r.customerId
        ? await tx.select({ name: customers.fullName }).from(customers).where(eq(customers.id, r.customerId))
        : await tx.select({ name: ipmMembers.fullName }).from(ipmMembers).where(eq(ipmMembers.id, r.subjectId ?? '00000000-0000-0000-0000-000000000000'));
      const params = stepParams(r.ref, step.code, c?.name ?? '');
      const href = `/approvals?open=${r.id}`;
      const base = { branchId: r.branchId, entityType: 'request', entityId: r.id, href, params, dueAt: r.slaDueAt };
      const reached: { level: 1 | 2 | 3; details: Record<string, unknown> }[] = [];
      for (let level = (r.escalationLevel + 1) as 1 | 2 | 3; level <= target; level = (level + 1) as 1 | 2 | 3) {
        if (level === 1) {
          // The reminder goes where the step's item went: the person it was given to, or each person who can act on it
          // (never the raiser or the appraiser of record), else the role.
          const people = r.assigneeStaffId ? [] : await stepAudience(tx, r, step, role);
          if (r.assigneeStaffId) {
            await createActionItem(tx, { ...base, kind: 'workflow.stepOverdue', assigneeStaffId: r.assigneeStaffId, dedupeKey: `${key}:L1` });
          } else if (people.length === 0) {
            await createActionItem(tx, { ...base, kind: 'workflow.stepOverdue', assigneeRole: role, dedupeKey: `${key}:L1` });
          } else {
            for (const p of people) await createActionItem(tx, { ...base, kind: 'workflow.stepOverdue', assigneeStaffId: p, dedupeKey: `${key}:L1:${p}` });
          }
          reached.push({ level, details: { level, to: LEVEL_NAMES[1] } });
          out.reminded++;
        } else if (level === 2) {
          const department = depts?.[role];
          const heads = department ? await departmentHeads(tx, department, r.branchId) : [];
          if (heads.length === 0) {
            out.blocked++;
            continue;
          }
          for (const h of heads) await createActionItem(tx, { ...base, kind: 'workflow.escalated', assigneeStaffId: h, dedupeKey: `${key}:L2:${h}` });
          reached.push({ level, details: { level, to: LEVEL_NAMES[2], department, heads: heads.length } });
          out.escalated++;
        } else {
          await createActionItem(tx, { ...base, kind: 'workflow.escalated', assigneeRole: 'OH', dedupeKey: `${key}:L3` });
          reached.push({ level, details: { level, to: LEVEL_NAMES[3] } });
          out.escalated++;
        }
      }
      const top = reached.at(-1)?.level;
      if (top === undefined) return out;
      const [u] = await tx
        .update(requests)
        .set({ escalationLevel: top, escalatedAt: now })
        .where(and(eq(requests.id, r.id), eq(requests.escalationLevel, r.escalationLevel)))
        .returning({ id: requests.id });
      if (!u) throw new LostRace();
      const [m] = await tx.select({ seq: sql<number>`coalesce(max(${requestHistory.seq}), 0)::int` }).from(requestHistory).where(eq(requestHistory.requestId, r.id));
      let seq = m?.seq ?? 0;
      await tx.insert(requestHistory).values(reached.map((x) => ({
        requestId: r.id, seq: ++seq, action: 'ESCALATED' as const, actorStaffId: null, round: r.round, fromStep: step.code, toStep: step.code,
        fromStatus: 'PENDING' as const, toStatus: 'PENDING' as const, details: toAuditJson(x.details) as Record<string, unknown>, at: now,
      })));
      return out;
    }).catch((e: unknown) => {
      if (e instanceof LostRace) return { reminded: 0, escalated: 0, blocked: 0, skipped: 1 };
      // Final review M4: one failing request must not stop the run for every request after it (the job runs every
      // minute). Logged by its opaque id and the error name only (no message: it may carry personal data); retried next run.
      console.warn('[workflow.escalate] request skipped', { requestId: id, error: e instanceof Error ? e.name : typeof e });
      return { reminded: 0, escalated: 0, blocked: 0, skipped: 1 };
    });
    result.reminded += r1.reminded;
    result.escalated += r1.escalated;
    result.blocked += r1.blocked;
    skipped += r1.skipped;
  }
  // One MD item while anything is blocked; it closes only after a full run (no busy rows) found nothing blocked.
  if (result.blocked > 0) {
    await createActionItem(db, { kind: BLOCKED_KEY, assigneeRole: 'MD', href: '/admin/workflow#escalation', dedupeKey: BLOCKED_KEY });
  } else if (skipped === 0) {
    await completeActionItemsByDedupeKey(db, BLOCKED_KEY);
  }
  return result;
}
