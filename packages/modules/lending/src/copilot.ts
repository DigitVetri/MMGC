// Stage 10 · C — the case copilot's facts for a gold-loan request, and the submit rule: a STOP is refused; WARNs go ahead
// only with a reason (kept on the request; the approver sees findings and reason).
import { appraisalEligibilitySchema, copilotFindings, todayIST, type CopilotFinding } from '@mmgc/domain';
import { sql, type DbOrTx } from '@mmgc/db';
import { getSetting, ValidationError } from '@mmgc/platform';
import { collectionFacts } from './collection-facts';

export async function copilotReview(db: DbOrTx, q: {
  customerId: string; eligibility: unknown; schemeId: string; schemeVersion: number; amountPaise: string; mismatches: string[] | null; excludeRequestId?: string;
}): Promise<CopilotFinding[]> {
  const cfg = (await getSetting(db, 'ai.copilot'))!;
  const today = todayIST();
  const el = appraisalEligibilitySchema.safeParse(q.eligibility);
  const offer = el.success ? el.data.schemes.find((s) => s.schemeId === q.schemeId && s.schemeVersion === q.schemeVersion) : undefined;
  const amount = BigInt(q.amountPaise);
  const eligible = offer ? BigInt(offer.eligiblePaise) : 0n;
  const loanLtvBps = offer?.ltvBps != null && eligible > 0n ? Number((BigInt(offer.ltvBps) * amount) / eligible) : null;
  const [p] = (await db.execute(sql`SELECT
      (SELECT count(*)::int FROM loans WHERE customer_id = ${q.customerId} AND created_at >= now() - interval '365 days') AS past_count,
      (SELECT avg(principal_paise)::bigint::text FROM loans WHERE customer_id = ${q.customerId} AND created_at >= now() - interval '365 days') AS past_avg,
      (SELECT count(*)::int FROM loans WHERE customer_id = ${q.customerId}) AS ever,
      (SELECT count(*)::int FROM requests WHERE customer_id = ${q.customerId} AND type IN ('GOLD_LOAN', 'LOAN_TOPUP') AND status = 'COMPLETED'
        AND raised_at >= now() - make_interval(days => ${cfg.recentDays}) AND id <> ${q.excludeRequestId ?? '00000000-0000-0000-0000-000000000000'}::uuid) AS recent,
      (SELECT coalesce(array_agg(type::text ORDER BY type), '{}') FROM documents WHERE customer_id = ${q.customerId} AND type IN ('AADHAAR', 'PAN')
        AND superseded_at IS NULL AND expiry_date < ${today}::date) AS expired`)).rows as [{ past_count: number; past_avg: string | null; ever: number; recent: number; expired: string[] }];
  const live = (await db.execute(sql`SELECT id FROM loans WHERE customer_id = ${q.customerId} AND status <> 'CLOSED'`)).rows as { id: string }[];
  let overdue = 0;
  for (const l of live) {
    try { overdue = Math.max(overdue, (await collectionFacts(db, l.id, today)).daysOverdue); } catch { /* not a serviced loan */ }
  }
  return copilotFindings({
    amountPaise: amount, loanLtvBps, maxLtvBps: offer?.maxLtvBps ?? null, pastCount: p!.past_count, pastAvgPaise: p!.past_avg === null ? null : BigInt(p!.past_avg),
    everLoans: p!.ever, recentRequests: p!.recent, otherOverdueDays: overdue, expiredIds: p!.expired, mismatches: q.mismatches,
  }, cfg);
}

/** At submit: STOP → refused; WARN without a reason → refused with the findings; else what to keep on the request. */
export function copilotGate(findings: CopilotFinding[], reason: string | null | undefined): { findings: CopilotFinding[]; reason: string | null } | undefined {
  if (!findings.length) return undefined;
  const stops = findings.filter((f) => f.level === 'STOP');
  if (stops.length) throw new ValidationError(`Check before submitting: ${stops.map((f) => f.text).join(' ')}`, { copilotReason: stops.map((f) => f.text).join(' ') });
  const why = reason?.trim() || null;
  if (!why || why.length < 5) {
    const text = findings.map((f) => f.text).join(' ');
    throw new ValidationError(`Check before submitting: ${text} Give a reason to go ahead.`, { copilotReason: text });
  }
  return { findings, reason: why };
}
