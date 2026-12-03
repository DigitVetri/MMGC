// Owner: Stage 5 track B (approval summary slot for TAKEOVER / TAKEOVER_FUNDING; spec §4.4 — one screen: customer, KYC,
// lender lines, estimate per scheme, money at risk, MMGC's balances (show only), warnings) and the approver's per-line
// decision (DV 5.074): the generic decide form is not shown for takeovers (request-panel).
import { getTranslations } from 'next-intl/server';
import { formatBps, formatGrams, formatINR } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import { takeoverApprovalSummary } from '@mmgc/takeovers';
import { getRequest } from '@mmgc/workflow';
import { Alert, Badge } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { DecideTakeover } from '../../takeovers/_b/views';

export async function TakeoverSummary({ requestId, actor }: { requestId: string; data: unknown; actor: Actor }) {
  const t = await getTranslations('takeoverPayouts.summary');
  const db = getDb();
  const [s, r] = await Promise.all([takeoverApprovalSummary(db, actor, requestId), getRequest(db, actor, requestId)]);
  const e = s.estimate.estimate;
  return (
    <div className="space-y-4">
      <p className="text-sm">
        <a className="underline" href={`/takeovers/${s.takeover.id}`}>{s.takeover.ref}</a> · {s.takeover.customerName}{' '}
        <Badge tone={s.kycVerified ? 'ok' : 'danger'}>{s.kycVerified ? t('kycOk') : t('kycNot')}</Badge>
      </p>
      {s.warnings.map((w) => <Alert key={w} tone="warn">{w}</Alert>)}
      <ul className="divide-y divide-line text-sm">
        {s.takeover.lines.map((l) => (
          <li key={l.id} className="grid gap-1 py-2 sm:grid-cols-[1fr_8rem_8rem_8rem]">
            <span>{l.lineNo}. {l.lenderName} <span className="font-mono text-muted">{l.lenderLoanNo}</span></span>
            <span className="tabular-nums">{l.grossMg === null ? '—' : formatGrams(l.grossMg)}</span>
            <span className="tabular-nums">{formatINR((l.closingPaise ?? 0n) + l.lenderChargesPaise)}</span>
            <span>{l.approved === true ? <Badge tone="ok">{t('approved')}</Badge> : l.approved === false ? <Badge tone="danger">{t('rejected')}</Badge> : null}</span>
          </li>
        ))}
      </ul>
      {e && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
          <dt className="text-muted">{t('value')}</dt><dd className="tabular-nums">{formatINR(e.valuation.metalValuePaise)}</dd>
          <dt className="text-muted">{t('payment')}</dt><dd className="tabular-nums">{formatINR(e.paymentPaise)}</dd>
          <dt className="text-muted">{t('cover')}</dt><dd className="tabular-nums">{e.coverBps === null ? '—' : formatBps(e.coverBps)}</dd>
          <dt className="text-muted">{t('atRisk')}</dt><dd className="tabular-nums">{formatINR(s.estimate.moneyAtRiskPaise)}</dd>
          <dt className="text-muted">{t('usable')}</dt><dd className="tabular-nums">{formatINR(s.estimate.funding.usablePaise)}</dd>
        </dl>
      )}
      {s.estimate.eligibility.length > 0 && (
        <ul className="text-sm">
          {s.estimate.eligibility.map((x) => (
            <li key={`${x.schemeId}:${x.schemeVersion}`} className="flex justify-between gap-2"><span>{x.schemeName}</span>
              <span className="tabular-nums">{x.eligiblePaise === null ? t('notEligible') : formatINR(x.eligiblePaise)}</span></li>
          ))}
        </ul>
      )}
      {r.status === 'PENDING' && r.can.decide && s.takeover.status === 'SUBMITTED' && (
        <DecideTakeover requestId={requestId} version={r.version} lines={s.takeover.lines.map((l) => ({ id: l.id, label: `${l.lineNo}. ${l.lenderName} · ${formatINR((l.closingPaise ?? 0n) + l.lenderChargesPaise)}` }))} />
      )}
    </div>
  );
}
