import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { latestJobRun, listAudit } from '@mmgc/platform';
import { Alert, Input, PageHeader, buttonClass } from '@mmgc/ui';
import { AUDIT_VERIFY_JOB, auditCheckStatus } from '@/lib/audit-check';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

type SP = Promise<Record<string, string | string[] | undefined>>;
/** A repeated query parameter (?a=1&a=2) arrives as an array: use the first value. */
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';

export default async function AuditPage({ searchParams }: { searchParams: SP }) {
  await requireUser({ permission: 'audit.view' });
  const raw = await searchParams;
  const sp = { type: first(raw.type), action: first(raw.action), before: first(raw.before) };
  const t = await getTranslations('audit');
  const ts = await getTranslations('security');
  const tc = await getTranslations('common');
  const format = await getFormatter();
  const db = getDb();
  const before = /^\d{1,19}$/.test(sp.before) && BigInt(sp.before) <= 9223372036854775807n ? BigInt(sp.before) : undefined;
  const [rows, lastCheck] = await Promise.all([
    listAudit(db, { entityType: sp.type || undefined, actionPrefix: sp.action || undefined, beforeSeq: before, limit: 100 }),
    latestJobRun(db, AUDIT_VERIFY_JOB),
  ]);
  // D10: the chain is verified by the nightly worker job; the page shows its last result.
  const check = auditCheckStatus(lastCheck, new Date());
  const when = (d: Date) => format.dateTime(d, { dateStyle: 'medium', timeStyle: 'short' });
  const last = rows.at(-1);
  const olderHref = last
    ? `/admin/audit?${new URLSearchParams({ ...(sp.type ? { type: sp.type } : {}), ...(sp.action ? { action: sp.action } : {}), before: last.seq.toString() })}`
    : null;

  return (
    <div className="space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {check.kind === 'ok' && <Alert tone="ok">{ts('auditLastRun', { when: when(check.at) })}</Alert>}
      {check.kind === 'broken' && <Alert tone="danger">{ts('auditLastRunBroken', { when: when(check.at), seq: check.seq })}</Alert>}
      {check.kind === 'failed' && <Alert tone="danger">{ts('auditLastRunFailed', { when: when(check.at) })}</Alert>}
      {check.kind === 'stale' && <Alert tone="warn">{ts('auditStale', { when: when(check.at) })}</Alert>}
      {check.kind === 'never' && <Alert tone="info">{ts('auditNeverRun')}</Alert>}
      <form className="flex flex-wrap items-end gap-3">
        <label className="text-sm">{t('entityType')}<Input name="type" defaultValue={sp.type} className="mt-1 w-40" /></label>
        <label className="text-sm">{t('action')}<Input name="action" defaultValue={sp.action} className="mt-1 w-48" /></label>
        <button type="submit" className={buttonClass('secondary', 'sm')}>{t('filter')}</button>
      </form>
      {/* Keyboard users must be able to scroll this region when the table is wider than the screen (axe scrollable-region-focusable). */}
      <div tabIndex={0} role="region" aria-label={t('title')} className="overflow-x-auto rounded-xl border border-line bg-surface focus-visible:outline-2 focus-visible:outline-accent">
        <table className="w-full text-sm" data-cards>
          <thead className="bg-sunken text-left text-xs uppercase text-muted">
            <tr>
              <th className="px-3 py-2">#</th><th className="px-3 py-2">{t('when')}</th><th className="px-3 py-2">{t('who')}</th>
              <th className="px-3 py-2">{t('what')}</th><th className="px-3 py-2">{t('entity')}</th><th className="px-3 py-2">{t('reason')}</th>
              <th className="px-3 py-2">{t('details')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={7} className="px-3 py-10 text-center text-muted">{t('empty')}</td></tr>}
            {rows.map((r) => (
              <tr key={r.seq.toString()} className="border-t border-line align-top">
                <td data-label="#" className="px-3 py-2 tabular-nums text-muted">{r.seq.toString()}</td>
                <td data-label={t('when')} className="px-3 py-2 whitespace-nowrap">{format.dateTime(r.at, { dateStyle: 'medium', timeStyle: 'medium' })}</td>
                <td data-label={t('who')} className="px-3 py-2">{r.actorName ?? tc('system')}</td>
                <td data-label={t('what')} className="px-3 py-2 font-mono text-xs">{r.action}</td>
                <td data-label={t('entity')} className="px-3 py-2 text-xs">{r.entityType}{r.entityId ? ` · ${r.entityId.slice(0, 8)}` : ''}</td>
                <td data-label={t('reason')} className="px-3 py-2">{r.reason ?? ''}</td>
                <td data-label={t('details')} className="px-3 py-2">
                  {(r.before != null || r.after != null) && (
                    <details>
                      <summary className="cursor-pointer text-accent">{t('details')}</summary>
                      <div className="mt-2 grid gap-2 sm:grid-cols-2">
                        <pre className="overflow-auto rounded bg-sunken p-2 text-xs"><strong>{t('before')}</strong>{'\n'}{JSON.stringify(r.before, null, 2)}</pre>
                        <pre className="overflow-auto rounded bg-sunken p-2 text-xs"><strong>{t('after')}</strong>{'\n'}{JSON.stringify(r.after, null, 2)}</pre>
                      </div>
                    </details>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {olderHref && rows.length === 100 && <Link href={olderHref} className={buttonClass('secondary', 'sm')}>{t('older')}</Link>}
    </div>
  );
}
