// Stage 9 · E — incentives and performance.
//   credit  → a completed GOLD_LOAN / LOAN_TOPUP / LOAN_RENEWAL / GOLD_PURCHASE / EMI_LOAN request counts for the person who
//             raised it, in the month it completed (IST); its amount is the request's amount, else the loan's principal.
//   list    → HR prepares a finished month from the MD's rules (incentives.rules) → the OH reviews → an MD approves (three
//             people — DB). The OH or an MD may change a person's amount with a reason the person sees.
//   payroll → the approved amount is added to that month's payroll line (INCENTIVE_PAYROLL_LABEL).
//   staff   → see their own estimate ("estimate until approved") and, once approved, the final amount.
//   performance → per person per month: cases raised, completed, sent back to them, decisions made, and the average hours
//             from raising to completion.
import { z } from 'zod';
import { eq, incentiveLines, incentiveLists, sql, type DbOrTx } from '@mmgc/db';
import { INCENTIVE_SOURCES, INCENTIVE_SOURCE_REQUEST, addDays, computeIncentive, todayIST, type IncentiveCredit, type IncentiveSource } from '@mmgc/domain';
import { ConflictError, NotFoundError, ValidationError, assertCan, assertDifferentPeople, completeActionItemsByDedupeKey, createActionItem, getSetting, parseInput, recordAudit, type Actor } from '@mmgc/platform';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const lastDay = (month: string) => addDays(`${addDays(`${month}-01`, 32).slice(0, 7)}-01`, -1);
const SOURCE_OF = Object.fromEntries(Object.entries(INCENTIVE_SOURCE_REQUEST).map(([s, t]) => [t, s])) as Record<string, IncentiveSource>;

async function rulesOrRefuse(db: DbOrTx) {
  const r = await getSetting(db, 'incentives.rules');
  if (!r) throw new ValidationError('An MD must set the incentive rules for each role, in Settings.');
  return r;
}

/** Every credit of the month, by the staff member who raised it. */
async function creditsForMonth(db: DbOrTx, month: string, staffId?: string) {
  const types = INCENTIVE_SOURCES.map((s) => INCENTIVE_SOURCE_REQUEST[s]);
  const rows = (await db.execute(sql`SELECT r.id, r.type, r.raised_by, coalesce(r.amount_paise, l.principal_paise, 0)::text AS amount, coalesce(l.sub_head, left(r.id::text, 8)) AS ref
    FROM requests r LEFT JOIN loans l ON l.id = r.loan_id
    WHERE r.status = 'COMPLETED' AND r.withdrawn_at IS NULL AND r.type IN (${sql.join(types.map((t) => sql`${t}`), sql`, `)})
      AND (r.closed_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN ${`${month}-01`} AND ${lastDay(month)}
      ${staffId ? sql`AND r.raised_by = ${staffId}` : sql``}
    ORDER BY r.closed_at`)).rows as { id: string; type: string; raised_by: string; amount: string; ref: string }[];
  const by = new Map<string, IncentiveCredit[]>();
  for (const r of rows) {
    const list = by.get(r.raised_by) ?? [];
    list.push({ source: SOURCE_OF[r.type]!, amountPaise: BigInt(r.amount), ref: r.ref });
    by.set(r.raised_by, list);
  }
  return by;
}

async function rolesOf(db: DbOrTx) {
  const rows = (await db.execute(sql`SELECT staff_id, array_agg(role::text) AS roles FROM staff_roles GROUP BY staff_id`)).rows as { staff_id: string; roles: string[] }[];
  return new Map(rows.map((r) => [r.staff_id, r.roles]));
}

/** incentives.prepare — prepare (or, while PREPARED, re-prepare) a finished month's list. */
export async function prepareIncentiveList(db: DbOrTx, actor: Actor, month: string): Promise<{ listId: string; people: number; totalPaise: bigint }> {
  assertCan(actor, 'incentives.prepare');
  if (!MONTH.test(month) || month >= todayIST().slice(0, 7)) throw new ValidationError('Choose a finished month.');
  const rules = await rulesOrRefuse(db);
  return db.transaction(async (tx) => {
    let [list] = await tx.select().from(incentiveLists).where(eq(incentiveLists.month, month)).for('update');
    if (list && list.status !== 'PREPARED') throw new ConflictError(`${month}'s incentive list is already ${list.status.toLowerCase()}.`);
    if (list) await tx.delete(incentiveLines).where(eq(incentiveLines.listId, list.id));
    else [list] = await tx.insert(incentiveLists).values({ month, preparedBy: actor.staffId }).returning();
    const credits = await creditsForMonth(tx, month);
    const roles = await rolesOf(tx);
    const emps = (await tx.execute(sql`SELECT id, staff_id FROM employees WHERE staff_id IS NOT NULL`)).rows as { id: string; staff_id: string }[];
    let people = 0; let total = 0n;
    for (const e of emps) {
      const c = credits.get(e.staff_id);
      if (!c?.length) continue;
      const r = computeIncentive(roles.get(e.staff_id) ?? [], c, rules);
      await tx.insert(incentiveLines).values({
        listId: list!.id, employeeId: e.id, credits: r.lines.map((l) => ({ ref: l.ref, source: l.source, paise: l.paise.toString() })), note: r.note, computedPaise: r.total, amountPaise: r.total,
      });
      people += 1; total += r.total;
    }
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'incentives.prepared', entityType: 'incentive_list', entityId: list!.id, after: { month, people, totalPaise: total.toString() }, ip: actor.ip });
    return { listId: list!.id, people, totalPaise: total };
  });
}

/** incentives.review or incentives.approve — change one person's amount (before approval), with a reason they see. */
export async function changeIncentiveAmount(db: DbOrTx, actor: Actor, input: { lineId: string; rupees: string; reason: string }) {
  const v = parseInput(z.object({ lineId: z.string().uuid(), rupees: z.string().regex(/^\d{1,9}(\.\d{1,2})?$/, 'Enter an amount in rupees.'), reason: z.string().trim().min(5).max(300) }), input);
  const [w, f = ''] = v.rupees.split('.');
  const paise = BigInt(w!) * 100n + BigInt(f.padEnd(2, '0'));
  return db.transaction(async (tx) => {
    const [l] = await tx.select().from(incentiveLines).where(eq(incentiveLines.id, v.lineId)).for('update');
    if (!l) throw new NotFoundError('This line was not found.');
    const [list] = await tx.select().from(incentiveLists).where(eq(incentiveLists.id, l.listId));
    assertCan(actor, list!.status === 'REVIEWED' ? 'incentives.approve' : 'incentives.review');
    if (list!.status === 'APPROVED') throw new ConflictError('This list is already approved.');
    await tx.update(incentiveLines).set({ amountPaise: paise, changeReason: v.reason, changedBy: actor.staffId }).where(eq(incentiveLines.id, l.id));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'incentives.amount_changed', entityType: 'incentive_list', entityId: l.listId, reason: v.reason,
      after: { employeeId: l.employeeId, fromPaise: l.amountPaise.toString(), toPaise: paise.toString() }, ip: actor.ip });
  });
}

/** incentives.review — an OH (not the preparer) reviews; incentives.approve — an MD (neither) approves. */
export async function advanceIncentiveList(db: DbOrTx, actor: Actor, input: { listId: string; step: 'review' | 'approve' }) {
  assertCan(actor, input.step === 'review' ? 'incentives.review' : 'incentives.approve');
  return db.transaction(async (tx) => {
    const [list] = await tx.select().from(incentiveLists).where(eq(incentiveLists.id, input.listId)).for('update');
    if (!list) throw new NotFoundError('This list was not found.');
    if (input.step === 'review') {
      if (list.status !== 'PREPARED') throw new ConflictError('This list is not waiting for review.');
      assertDifferentPeople(list.preparedBy, actor.staffId, 'prepare and review the same incentive list');
      await tx.update(incentiveLists).set({ status: 'REVIEWED', reviewedBy: actor.staffId }).where(eq(incentiveLists.id, list.id));
      await createActionItem(tx, { kind: 'hr.incentiveStep', assigneeRole: 'MD', entityType: 'incentive_list', entityId: list.id, href: '/hr/incentives', params: { month: list.month }, dedupeKey: `hr.incentiveStep:${list.id}` });
    } else {
      if (list.status !== 'REVIEWED') throw new ConflictError('This list is not waiting for an MD.');
      assertDifferentPeople(list.preparedBy, actor.staffId, 'prepare and approve the same incentive list');
      assertDifferentPeople(list.reviewedBy, actor.staffId, 'review and approve the same incentive list');
      await tx.update(incentiveLists).set({ status: 'APPROVED', approvedBy: actor.staffId }).where(eq(incentiveLists.id, list.id));
      await completeActionItemsByDedupeKey(tx, `hr.incentiveStep:${list.id}`);
    }
    await recordAudit(tx, { actorStaffId: actor.staffId, action: input.step === 'review' ? 'incentives.reviewed' : 'incentives.approved', entityType: 'incentive_list', entityId: list.id, after: { month: list.month }, ip: actor.ip });
  });
}

/** For payroll: the approved incentive of one person for a month (null when none). */
export async function incentiveForMonth(db: DbOrTx, employeeId: string, month: string): Promise<bigint | null> {
  const [r] = (await db.execute(sql`SELECT l.amount_paise::text AS a FROM incentive_lines l JOIN incentive_lists s ON s.id = l.list_id
    WHERE s.month = ${month} AND s.status = 'APPROVED' AND l.employee_id = ${employeeId}`)).rows as { a: string }[];
  return r ? BigInt(r.a) : null;
}

/** incentives.view — every list. */
export async function listIncentiveLists(db: DbOrTx, actor: Actor) {
  assertCan(actor, 'incentives.view');
  return (await db.execute(sql`SELECT s.id, s.month, s.status, s.prepared_by, s.reviewed_by, count(l.id)::int AS people, coalesce(sum(l.amount_paise), 0)::text AS total
    FROM incentive_lists s LEFT JOIN incentive_lines l ON l.list_id = s.id GROUP BY s.id ORDER BY s.month DESC`)).rows as { id: string; month: string; status: string; prepared_by: string; reviewed_by: string | null; people: number; total: string }[];
}

/** incentives.view — one list's lines. */
export async function incentiveListLines(db: DbOrTx, actor: Actor, listId: string) {
  assertCan(actor, 'incentives.view');
  return (await db.execute(sql`SELECT l.id, l.credits, l.note, l.computed_paise::text AS computed, l.amount_paise::text AS amount, l.change_reason, e.code, e.full_name
    FROM incentive_lines l JOIN employees e ON e.id = l.employee_id WHERE l.list_id = ${listId} ORDER BY e.code`)).rows as {
    id: string; credits: { ref: string; source: string; paise: string }[]; note: string | null; computed: string; amount: string; change_reason: string | null; code: string; full_name: string;
  }[];
}

/** The signed-in person's incentive for a month: the approved amount if approved, else an estimate from today's rules. */
export async function myIncentive(db: DbOrTx, actor: Actor, month: string) {
  if (!MONTH.test(month)) throw new ValidationError('Choose a month.');
  const [approved] = (await db.execute(sql`SELECT l.amount_paise::text AS amount, l.computed_paise::text AS computed, l.change_reason, l.credits FROM incentive_lines l
    JOIN incentive_lists s ON s.id = l.list_id JOIN employees e ON e.id = l.employee_id WHERE s.month = ${month} AND s.status = 'APPROVED' AND e.staff_id = ${actor.staffId}`)).rows as {
    amount: string; computed: string; change_reason: string | null; credits: { ref: string; source: string; paise: string }[];
  }[];
  if (approved) return { final: true as const, totalPaise: BigInt(approved.amount), changeReason: approved.change_reason, lines: approved.credits.map((c) => ({ ...c, paise: BigInt(c.paise) })), note: null };
  const rules = await getSetting(db, 'incentives.rules');
  if (!rules) return null;
  const credits = (await creditsForMonth(db, month, actor.staffId)).get(actor.staffId) ?? [];
  const r = computeIncentive(actor.roles, credits, rules);
  return { final: false as const, totalPaise: r.total, changeReason: null, lines: r.lines, note: r.note };
}

export interface PerformanceRow { staffId: string; name: string; raised: number; completed: number; sentBack: number; decisions: number; avgHours: number | null }

/** One month's measures per person (or for one person). */
async function measures(db: DbOrTx, month: string, staffId?: string): Promise<PerformanceRow[]> {
  const from = `${month}-01`; const to = lastDay(month);
  const inMonth = (col: string) => sql.raw(`(${col} AT TIME ZONE 'Asia/Kolkata')::date BETWEEN '${from}' AND '${to}'`);
  return ((await db.execute(sql`SELECT s.id AS "staffId", s.name,
      (SELECT count(*) FROM requests r WHERE r.raised_by = s.id AND ${inMonth('r.raised_at')})::int AS raised,
      (SELECT count(*) FROM requests r WHERE r.raised_by = s.id AND r.status = 'COMPLETED' AND ${inMonth('r.closed_at')})::int AS completed,
      (SELECT count(*) FROM request_history h JOIN requests r ON r.id = h.request_id WHERE r.raised_by = s.id AND h.action = 'RETURNED' AND ${inMonth('h.at')})::int AS "sentBack",
      (SELECT count(*) FROM request_history h WHERE h.actor_staff_id = s.id AND h.action IN ('APPROVED', 'RETURNED', 'REJECTED') AND ${inMonth('h.at')})::int AS decisions,
      (SELECT round(avg(extract(epoch FROM r.closed_at - r.raised_at) / 3600)::numeric, 1)::float FROM requests r WHERE r.raised_by = s.id AND r.status = 'COMPLETED' AND ${inMonth('r.closed_at')}) AS "avgHours"
    FROM staff s WHERE s.active ${staffId ? sql`AND s.id = ${staffId}` : sql``} ORDER BY s.name`)).rows as unknown as PerformanceRow[]);
}

/** performance.view — everyone's month. */
export async function performanceForMonth(db: DbOrTx, actor: Actor, month: string) {
  assertCan(actor, 'performance.view');
  if (!MONTH.test(month)) throw new ValidationError('Choose a month.');
  return measures(db, month);
}

/** The signed-in person's own month (never anyone else's). */
export async function myPerformance(db: DbOrTx, actor: Actor, month: string) {
  if (!MONTH.test(month)) throw new ValidationError('Choose a month.');
  return (await measures(db, month, actor.staffId))[0] ?? null;
}
