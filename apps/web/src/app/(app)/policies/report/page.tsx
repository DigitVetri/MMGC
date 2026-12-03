// Owner: 3b track F. The daily auto-approval report (PDF §12.1: "lists it in a daily report to the OH and MDs"):
// a day's requests approved or routed by a policy, per policy, each with the evidence it relied on. policies.report.view.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR, isIsoDate, policyEvidenceSchema, todayIST } from '@mmgc/domain';
import { Alert, Button, Card, CardBody, Field, Input, Money, PageHeader } from '@mmgc/ui';
import { listAutoApprovals, type AutoApprovalRow } from '@mmgc/workflow';
import { EvidenceTable } from '@/app/(app)/approvals/summaries/policy-evidence';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

const day = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

export default async function Page({ searchParams }: { searchParams: Promise<{ date?: string | string[] }> }) {
  const user = await requireUser({ permission: 'policies.report.view' });
  const t = await getTranslations('policies');
  const tw = await getTranslations('workflow');
  const raw = (await searchParams).date;
  const asked = typeof raw === 'string' ? raw : undefined;
  const badDate = asked !== undefined && !isIsoDate(asked);
  const date = asked && !badDate ? asked : todayIST();
  const rows = await listAutoApprovals(getDb(), user.actor, date);
  const total = rows.reduce((s, r) => s + (r.amountPaise ?? 0n), 0n);
  const byPolicy = new Map<string, { code: string; version: number; count: number; amount: bigint }>();
  for (const r of rows) {
    const k = `${r.policyCode}:${r.policyVersion}`;
    const cur = byPolicy.get(k) ?? { code: r.policyCode, version: r.policyVersion, count: 0, amount: 0n };
    byPolicy.set(k, { ...cur, count: cur.count + 1, amount: cur.amount + (r.amountPaise ?? 0n) });
  }
  const step = (code: string) => (tw.has(`steps.${code}`) ? tw(`steps.${code}`) : code);
  const what = (r: AutoApprovalRow) => (r.action === 'APPROVE' ? t('report.approved', { step: step(r.stepCode) }) : t('report.routed', { step: step(r.stepCode) }));

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t('reportTitle')} subtitle={t('reportSubtitle')} />
      <Card>
        <CardBody>
          <form method="get" className="flex flex-wrap items-end gap-3" aria-label={t('report.date')}>
            <Field label={t('report.date')} htmlFor="report-date" error={badDate ? t('report.badDate') : undefined}>
              <Input id="report-date" name="date" type="date" defaultValue={date} max={todayIST()} />
            </Field>
            <Button type="submit" variant="secondary">{t('report.show')}</Button>
          </form>
        </CardBody>
      </Card>
      <p className="text-base font-medium" role="status">{t('report.summary', { date: day(date), count: rows.length, amount: formatINR(total) })}</p>
      {rows.length === 0 ? (
        <Alert tone="info">{t('report.none')}</Alert>
      ) : (
        <>
          <section aria-labelledby="per-policy" className="space-y-2">
            <h2 id="per-policy" className="text-lg font-semibold">{t('report.perPolicy')}</h2>
            <ul className="space-y-1 text-sm">
              {[...byPolicy.values()].map((p) => (
                <li key={`${p.code}:${p.version}`} className="tabular-nums">{t('report.perPolicyRow', { code: p.code, version: p.version, count: p.count, amount: formatINR(p.amount) })}</li>
              ))}
            </ul>
          </section>
          <div className="overflow-x-auto rounded-xl border border-line focus-visible:outline-2 focus-visible:outline-accent" tabIndex={0} role="region" aria-label={t('report.caption')}>
            <table data-cards className="w-full text-sm">
              <caption className="sr-only">{t('report.caption')}</caption>
              <thead className="bg-sunken text-left text-xs uppercase tracking-wide text-muted">
                <tr>
                  {(['ref', 'customer', 'kind', 'amount', 'policy', 'what', 'evidence'] as const).map((c) => (
                    <th key={c} scope="col" className={`px-3 py-2${c === 'amount' ? ' text-right' : ''}`}>{t(`report.${c}`)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const e = policyEvidenceSchema.safeParse(r.evidence);
                  return (
                    <tr key={`${r.requestId}-${r.stepCode}-${r.action}`} className="border-t border-line align-top">
                      <td data-label={t('report.ref')} className="px-3 py-2 font-medium">
                        <Link href={`/approvals?open=${r.requestId}`} className="inline-flex min-h-11 items-center underline" aria-label={`${t('report.open')} ${r.ref}`}>{r.ref}</Link>
                      </td>
                      <td data-label={t('report.customer')} className="px-3 py-2">{r.customerName}</td>
                      <td data-label={t('report.kind')} className="px-3 py-2">{tw.has(`requestTypes.${r.type}`) ? tw(`requestTypes.${r.type}`) : r.type}</td>
                      <td data-label={t('report.amount')} className="px-3 py-2 text-right tabular-nums">{r.amountPaise === null ? '—' : <Money paise={r.amountPaise} />}</td>
                      <td data-label={t('report.policy')} className="px-3 py-2">{`${r.policyCode} v${r.policyVersion}`}</td>
                      <td data-label={t('report.what')} className="px-3 py-2">{what(r)}</td>
                      <td data-label={t('report.evidence')} className="px-3 py-2">
                        {e.success ? (
                          <details>
                            <summary className="flex min-h-11 cursor-pointer items-center underline">{t('report.openEvidence', { ref: r.ref })}</summary>
                            <div className="mt-2 min-w-64"><EvidenceTable evidence={e.data} caption={t('report.openEvidence', { ref: r.ref })} /></div>
                          </details>
                        ) : t('evidence.unavailable')}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
