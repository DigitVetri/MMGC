// Stage 5 · E — takeover intelligence (PDF §11.6; DV 5.141–5.147, 5.175): MDs and OH. Counted: takeovers submitted in the
// period (not DRAFT / CANCELLED; go-live openings included), by the day they were raised (IST). Amount = what the approved
// lines cost (paid where paid, else closing + charges). Starts fresh at go-live (DV 5.147).
import { sql, type DbOrTx } from '@mmgc/db';
import { addDays, todayIST } from '@mmgc/domain';
import { assertCan, can, parseInput, type Actor } from '@mmgc/platform';
import { z } from 'zod';
import type { IntelligenceReport } from './types';

export const intelligenceFiltersSchema = z.object({
  from: z.iso.date().optional(), to: z.iso.date().optional(), branchId: z.uuid().nullable().default(null),
}).refine((f) => !f.from || !f.to || f.from <= f.to, { message: 'The start must be on or before the end', path: ['from'] });

const bps = (n: number, d: number): number | null => (d === 0 ? null : Math.round((n * 10_000) / d));
type R = Record<string, unknown>;
const rows = async <T,>(db: DbOrTx, q: ReturnType<typeof sql>) => (await db.execute(q)).rows as T[];

/** takeover.intelligence.view. */
export async function takeoverIntelligence(db: DbOrTx, actor: Actor, input: unknown): Promise<IntelligenceReport> {
  assertCan(actor, 'takeover.intelligence.view');
  const f = parseInput(intelligenceFiltersSchema, input ?? {});
  const to = f.to ?? todayIST();
  const from = f.from ?? addDays(to, -364);
  // An OH sees their branches only; an MD everything.
  const branchIds = (await rows<{ id: string }>(db, sql`SELECT id FROM branches`)).map((b) => b.id)
    .filter((id) => can(actor, 'takeover.intelligence.view', { branchId: id }) && (!f.branchId || id === f.branchId));
  if (branchIds.length === 0) {
    return { from, to, byLender: [], byBranch: [], byMonth: [], byStaff: [], enquiryToTakeoverBps: null, takeoverToLoanBps: null, avgRateDifferenceBps: null, switchReasons: [], newLenders: [] };
  }
  const inBranches = sql`(${sql.join(branchIds.map((id) => sql`${id}::uuid`), sql`, `)})`;
  const tk = sql`SELECT t.* FROM takeovers t WHERE t.status::text NOT IN ('DRAFT', 'CANCELLED') AND t.branch_id IN ${inBranches}
                  AND (t.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN ${from}::date AND ${to}::date`;
  const lineAmount = sql`coalesce(l.paid_paise, coalesce(l.closing_paise, 0) + l.lender_charges_paise)`;
  const amountOf = sql`(SELECT coalesce(sum(${lineAmount}), 0) FROM takeover_lender_loans l WHERE l.takeover_id = t.id AND l.approved)`;

  const byLender = await rows<R>(db, sql`
    SELECT x.id AS lender_id, x.name AS lender_name, count(DISTINCT t.id)::int AS takeovers, coalesce(sum(${lineAmount}), 0)::text AS amount,
           round(avg(l.rate_bps_per_month))::int AS avg_rate,
           CASE WHEN sum(l.gross_mg) FILTER (WHERE l.closing_paise IS NOT NULL) > 0
                THEN (sum(l.closing_paise) FILTER (WHERE l.gross_mg IS NOT NULL) * 1000 / sum(l.gross_mg) FILTER (WHERE l.closing_paise IS NOT NULL))::text END AS per_gram
      FROM (${tk}) t JOIN takeover_lender_loans l ON l.takeover_id = t.id AND l.approved JOIN lenders x ON x.id = l.lender_id
     GROUP BY x.id, x.name ORDER BY count(DISTINCT t.id) DESC, x.name`);
  const byBranch = await rows<R>(db, sql`SELECT t.branch_id, count(*)::int AS n, sum(${amountOf})::text AS amount FROM (${tk}) t GROUP BY t.branch_id ORDER BY 2 DESC`);
  const byMonth = await rows<R>(db, sql`SELECT to_char(t.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') AS month, count(*)::int AS n, sum(${amountOf})::text AS amount
      FROM (${tk}) t GROUP BY 1 ORDER BY 1`);
  const byStaff = await rows<R>(db, sql`SELECT t.raised_by, count(*)::int AS n FROM (${tk}) t GROUP BY 1 ORDER BY 2 DESC`);
  const [counts] = await rows<{ total: number; to_loan: number }>(db, sql`
    SELECT count(*)::int AS total, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM takeover_conversions c WHERE c.takeover_id = t.id AND c.kind::text = 'LOAN'))::int AS to_loan FROM (${tk}) t`);
  const [enq] = await rows<{ dropped: number }>(db, sql`SELECT count(*)::int AS dropped FROM takeover_enquiries e WHERE e.takeover_id IS NULL AND e.branch_id IN ${inBranches}
      AND (e.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN ${from}::date AND ${to}::date`);
  // Lender's monthly rate − the monthly rate of the loan MMGC booked from the takeover (bps), averaged over the lines.
  const [diff] = await rows<{ d: string | null }>(db, sql`SELECT round(avg(l.rate_bps_per_month - n.roi_bps_per_month))::text AS d
      FROM (${tk}) t JOIN takeover_lender_loans l ON l.takeover_id = t.id AND l.approved AND l.rate_bps_per_month IS NOT NULL
      JOIN takeover_conversions c ON c.takeover_id = t.id AND c.kind::text = 'LOAN' JOIN loans n ON n.id = c.loan_id AND n.roi_bps_per_month IS NOT NULL`);
  const reasons = await rows<R>(db, sql`SELECT coalesce(t.switch_reason_code, 'NOT_SAID') AS code, count(*)::int AS n FROM (${tk}) t GROUP BY 1 ORDER BY 2 DESC`);
  const newLenders = await rows<R>(db, sql`
    SELECT x.id, x.name, count(f.id)::int AS n,
           round(avg(EXTRACT(EPOCH FROM (r.created_at - f.created_at)) / 86400)::numeric, 1)::text AS days
      FROM (${tk}) t JOIN takeover_fundings f ON f.takeover_id = t.id JOIN lenders x ON x.id = f.new_lender_id
      LEFT JOIN takeover_funding_repayments r ON r.funding_id = f.id AND r.is_final
     GROUP BY x.id, x.name ORDER BY 3 DESC`);
  const total = counts?.total ?? 0;
  return {
    from, to,
    byLender: byLender.map((r) => ({
      lenderId: String(r.lender_id), lenderName: String(r.lender_name), takeovers: Number(r.takeovers), amountPaise: BigInt(String(r.amount)),
      avgRateBpsPerMonth: r.avg_rate === null ? null : Number(r.avg_rate), loanPerGramPaise: r.per_gram === null ? null : BigInt(String(r.per_gram).split('.')[0]!),
    })),
    byBranch: byBranch.map((r) => ({ branchId: String(r.branch_id), takeovers: Number(r.n), amountPaise: BigInt(String(r.amount ?? '0')) })),
    byMonth: byMonth.map((r) => ({ month: String(r.month), takeovers: Number(r.n), amountPaise: BigInt(String(r.amount ?? '0')) })),
    byStaff: byStaff.map((r) => ({ staffId: String(r.raised_by), takeovers: Number(r.n) })),
    enquiryToTakeoverBps: bps(total, total + (enq?.dropped ?? 0)),
    takeoverToLoanBps: bps(counts?.to_loan ?? 0, total),
    avgRateDifferenceBps: diff?.d == null ? null : Number(diff.d),
    switchReasons: reasons.map((r) => ({ code: String(r.code), count: Number(r.n) })),
    newLenders: newLenders.map((r) => ({ lenderId: String(r.id), lenderName: String(r.name), fundings: Number(r.n), avgDaysToRepay: r.days === null ? null : Number(r.days) })),
  };
}

export type IntelligenceDrill = { by: 'LENDER' | 'BRANCH' | 'MONTH' | 'STAFF' | 'REASON'; key: string };

/**
 * takeover.intelligence.view — the takeovers behind one figure of the report (a lender, branch, month, raiser or switch
 * reason), with the report's own filters and branch scope; at most 200, newest first.
 */
export async function intelligenceTakeovers(db: DbOrTx, actor: Actor, input: unknown, drill: IntelligenceDrill): Promise<{ id: string; ref: string; customerName: string; status: string; amountPaise: bigint; createdOn: string }[]> {
  assertCan(actor, 'takeover.intelligence.view');
  const f = parseInput(intelligenceFiltersSchema, input ?? {});
  const to = f.to ?? todayIST();
  const from = f.from ?? addDays(to, -364);
  const branchIds = (await rows<{ id: string }>(db, sql`SELECT id FROM branches`)).map((b) => b.id)
    .filter((id) => can(actor, 'takeover.intelligence.view', { branchId: id }) && (!f.branchId || id === f.branchId));
  if (branchIds.length === 0) return [];
  const uuidKey = /^[0-9a-f-]{36}$/i.test(drill.key);
  const where = drill.by === 'LENDER' && uuidKey ? sql`EXISTS (SELECT 1 FROM takeover_lender_loans l WHERE l.takeover_id = t.id AND l.approved AND l.lender_id = ${drill.key}::uuid)`
    : drill.by === 'BRANCH' && uuidKey ? sql`t.branch_id = ${drill.key}::uuid`
    : drill.by === 'STAFF' && uuidKey ? sql`t.raised_by = ${drill.key}::uuid`
    : drill.by === 'MONTH' && /^\d{4}-\d{2}$/.test(drill.key) ? sql`to_char(t.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') = ${drill.key}`
    : drill.by === 'REASON' ? (drill.key === 'NOT_SAID' ? sql`t.switch_reason_code IS NULL` : sql`t.switch_reason_code = ${drill.key}`)
    : null;
  if (!where) return [];
  const inBranches = sql`(${sql.join(branchIds.map((id) => sql`${id}::uuid`), sql`, `)})`;
  const lineAmount = sql`coalesce(l.paid_paise, coalesce(l.closing_paise, 0) + l.lender_charges_paise)`;
  const out = await rows<{ id: string; ref: string; name: string; status: string; amount: string; on: string }>(db, sql`
    SELECT t.id, t.ref, c.full_name AS name, t.status::text AS status, (to_char(t.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')) AS on,
           (SELECT coalesce(sum(${lineAmount}), 0) FROM takeover_lender_loans l WHERE l.takeover_id = t.id AND l.approved)::text AS amount
      FROM takeovers t JOIN customers c ON c.id = t.customer_id
     WHERE t.status::text NOT IN ('DRAFT', 'CANCELLED') AND t.branch_id IN ${inBranches}
       AND (t.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN ${from}::date AND ${to}::date AND ${where}
     ORDER BY t.created_at DESC LIMIT 200`);
  return out.map((r) => ({ id: r.id, ref: r.ref, customerName: r.name, status: r.status, amountPaise: BigInt(r.amount), createdOn: r.on }));
}
