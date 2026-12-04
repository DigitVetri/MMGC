// Stage 10 · A: /ai/usage — reads and corrections per helper and document type, calls and tokens, paused types (an MD resumes).
import { getTranslations } from 'next-intl/server';
import { addDays, todayIST } from '@mmgc/domain';
import { aiUsage } from '@mmgc/kyc';
import { can } from '@mmgc/platform';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { ResumeTypeForm } from './forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';

export default async function AiUsagePage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const user = await requireUser({ permission: 'ai.usage.view' });
  const t = await getTranslations('ai.usage');
  const q = (await searchParams).month;
  const month = q && /^\d{4}-(0[1-9]|1[0-2])$/.test(q) ? q : todayIST().slice(0, 7);
  const { accuracy, calls, pauses } = await aiUsage(getDb(), user.actor, month);
  const prev = addDays(`${month}-01`, -1).slice(0, 7);
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={`${t('title')} · ${month}`} subtitle={t('subtitle')} actions={<a className="text-sm underline" href={`/ai/usage?month=${prev}`}>{prev}</a>} />
      {pauses.length > 0 && (
        <section className={card}>
          <h2 className="font-semibold">{t('pauses')}</h2>
          <ul className="space-y-2 text-sm">
            {pauses.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
                <span><b>{p.doc_type}</b> · {t('paused', { month: p.month, pct: String(p.corrected_pct) })}{p.resumed_at ? ` · ${t('resumed', { name: p.resumed_by ?? '', reason: p.resume_reason ?? '' })}` : ''}</span>
                {!p.resumed_at && can(user.actor, 'ai.resume') && <ResumeTypeForm pauseId={p.id} />}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className={card}>
        <h2 className="font-semibold">{t('accuracy')}</h2>
        {accuracy.length === 0 ? <p className="text-sm text-muted">{t('none')}</p> : (
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-muted"><th>{t('helper')}</th><th>{t('type')}</th><th className="text-right">{t('reads')}</th><th className="text-right">{t('fields')}</th><th className="text-right">{t('corrected')}</th><th className="text-right">{t('unread')}</th></tr></thead>
            <tbody>
              {accuracy.map((a) => {
                const read = a.fields - a.unread;
                const pct = read ? Math.round((a.corrected * 100) / read) : 0;
                return <tr key={`${a.helper}${a.doc_type}`} className="border-b border-line"><td className="py-1">{a.helper}</td><td>{a.doc_type}</td><td className="text-right">{a.reads}</td><td className="text-right">{a.fields}</td><td className="text-right">{a.corrected} ({pct} %)</td><td className="text-right">{a.unread}</td></tr>;
              })}
            </tbody>
          </table>
        )}
      </section>
      <section className={card}>
        <h2 className="font-semibold">{t('calls')}</h2>
        {calls.length === 0 ? <p className="text-sm text-muted">{t('none')}</p> : (
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-muted"><th>{t('purpose')}</th><th className="text-right">{t('calls')}</th><th className="text-right">{t('failed')}</th><th className="text-right">{t('tokensIn')}</th><th className="text-right">{t('tokensOut')}</th><th className="text-right">{t('avgMs')}</th></tr></thead>
            <tbody>{calls.map((c) => <tr key={c.purpose} className="border-b border-line"><td className="py-1">{c.purpose}</td><td className="text-right">{c.calls}</td><td className="text-right">{c.failed}</td><td className="text-right">{c.tokens_in}</td><td className="text-right">{c.tokens_out}</td><td className="text-right">{c.avg_ms}</td></tr>)}</tbody>
          </table>
        )}
      </section>
    </div>
  );
}
