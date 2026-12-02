// Owner: 3b track F. The Approvals panel's one-screen summary of any request a policy approved or routed (policy code, version, evidence) (PDF §7.1). Contract slot:
// returns nothing until the track fills it; keep the export and props.
import { getFormatter, getTranslations } from 'next-intl/server';
import { formatBps, formatINR, type PolicyEvidence } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import { Badge } from '@mmgc/ui';
import { policyDecisionsForRequest } from '@mmgc/workflow';
import { getDb } from '@/server/db';

type Check = PolicyEvidence['checks'][number];
type T = Awaited<ReturnType<typeof getTranslations>>;

const day = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** What the condition needed, in words (thresholds are the MD's numbers, as stored in the version). */
function needed(t: T, c: Check): string {
  switch (c.condition) {
    case 'LTV_BELOW_BPS': return typeof c.threshold === 'number' ? t('needs.below', { value: formatBps(c.threshold) }) : String(c.threshold);
    case 'AMOUNT_BELOW_PAISE': return typeof c.threshold === 'string' ? t('needs.below', { value: formatINR(BigInt(c.threshold)) }) : String(c.threshold);
    case 'MIN_CLOSED_LOANS': return t('needs.atLeast', { value: String(c.threshold) });
    case 'HISTORY_COVERS_WINDOW':
      return isDate(c.threshold) ? t('needs.historyFrom', { date: day(c.threshold) }) : t('needs.historyMonths', { months: Number(c.threshold) });
    case 'NO_OVERDUE_MONTHS': case 'CLEAN_HISTORY_MONTHS': return t('needs.noneIn', { months: Number(c.threshold) });
    default: return t('needs.yes');
  }
}

/** The value the policy saw, in words. */
function seen(t: T, c: Check): string {
  const v = c.actual;
  if (v === null) return t('seen.unknown');
  switch (c.condition) {
    case 'LTV_BELOW_BPS': return typeof v === 'number' ? formatBps(v) : String(v);
    case 'AMOUNT_BELOW_PAISE': return typeof v === 'string' ? formatINR(BigInt(v)) : String(v);
    case 'HISTORY_COVERS_WINDOW': return isDate(v) ? t('seen.since', { date: day(v) }) : String(v);
    case 'NO_OVERDUE_MONTHS': case 'CLEAN_HISTORY_MONTHS': return typeof v === 'number' ? t('seen.overdue', { count: v }) : String(v);
    case 'LOAN_HISTORY_READABLE':
      if (typeof v === 'string') return t.has(`unreadable.${v}`) ? t(`unreadable.${v}` as 'unreadable.UNREADABLE') : v;
      return v ? t('seen.yes') : t('seen.no');
    default: return typeof v === 'boolean' ? (v ? t('seen.yes') : t('seen.no')) : String(v);
  }
}

/** Each condition the policy checked: what it needed, what it saw, met or not (shared by the report page). */
export async function EvidenceTable({ evidence, caption }: { evidence: PolicyEvidence; caption?: string }) {
  const t = await getTranslations('policies');
  const label = caption ?? t('evidence.caption');
  return (
    <div className="overflow-x-auto rounded-lg border border-line focus-visible:outline-2 focus-visible:outline-accent" tabIndex={0} role="region" aria-label={label}>
      <table data-cards className="w-full text-sm">
        <caption className="sr-only">{label}</caption>
        <thead className="bg-sunken text-left text-xs uppercase tracking-wide text-muted">
          <tr>
            <th scope="col" className="px-3 py-2">{t('evidence.condition')}</th>
            <th scope="col" className="px-3 py-2">{t('evidence.needed')}</th>
            <th scope="col" className="px-3 py-2">{t('evidence.seen')}</th>
            <th scope="col" className="px-3 py-2">{t('evidence.met')}</th>
          </tr>
        </thead>
        <tbody>
          {evidence.checks.map((c) => (
            <tr key={c.condition} className="border-t border-line align-top">
              <td data-label={t('evidence.condition')} className="px-3 py-2 font-medium">{t.has(`checks.${c.condition}`) ? t(`checks.${c.condition}` as 'checks.KYC_VERIFIED') : c.condition}</td>
              <td data-label={t('evidence.needed')} className="px-3 py-2 tabular-nums">{needed(t, c)}</td>
              <td data-label={t('evidence.seen')} className="px-3 py-2 tabular-nums">{seen(t, c)}</td>
              <td data-label={t('evidence.met')} className="px-3 py-2">
                <Badge tone={c.passed ? 'ok' : 'danger'}>{c.passed ? t('evidence.metYes') : t('evidence.metNo')}</Badge>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export async function PolicyEvidenceSummary({ requestId, type: _type, data: _data, actor }: { requestId: string; type: string; data: unknown; actor: Actor }) {
  const decisions = await policyDecisionsForRequest(getDb(), actor, requestId);
  if (decisions.length === 0) return null;
  const t = await getTranslations('policies');
  const tw = await getTranslations('workflow');
  const format = await getFormatter();
  const step = (code: string) => (tw.has(`steps.${code}`) ? tw(`steps.${code}` as 'steps.OH_APPROVAL') : code);
  return (
    <div className="mt-3 space-y-3" data-testid="policy-evidence">
      {decisions.map((d) => (
        <section key={`${d.action}-${d.round}-${d.stepCode}`} className="space-y-2 rounded-lg border border-line p-3" aria-label={
          d.action === 'APPROVE' ? t('evidence.approved', { code: d.policyCode, version: d.policyVersion }) : t('evidence.routed', { code: d.policyCode, version: d.policyVersion })
        }>
          <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            <Badge tone={d.action === 'APPROVE' ? 'ok' : 'gold'}>
              {d.action === 'APPROVE' ? t('evidence.approved', { code: d.policyCode, version: d.policyVersion }) : t('evidence.routed', { code: d.policyCode, version: d.policyVersion })}
            </Badge>
            <span className="font-normal text-muted">{t('evidence.step', { step: step(d.stepCode), date: format.dateTime(d.at, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }) })}</span>
          </p>
          {d.evidence ? <EvidenceTable evidence={d.evidence} /> : <p className="text-sm text-muted">{t('evidence.unavailable')}</p>}
        </section>
      ))}
    </div>
  );
}
