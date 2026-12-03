// Stage 6 · E1: one margin call — what it asks, the deadline, the notice (MD-approved wording, WhatsApp), the OH's
// approval, extensions (append-only), and how it closed.
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { liveRecoveryCaseOf, marginCallDetail, recoveryRules } from '@mmgc/collection';
import { formatBps, formatINR } from '@mmgc/domain';
import { can } from '@mmgc/platform';
import { Alert, Badge, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { ApproveNoticeButton, ExtendForm, MarkSentButton } from '../forms';
import { OpenRecoveryForm } from '../../recovery/forms';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser({ permission: 'marginCall.view' });
  const { id } = await params;
  const d = await marginCallDetail(getDb(), user.actor, id);
  if (!d) notFound();
  const t = await getTranslations('marginCalls');
  const tr = await getTranslations('recovery');
  const lapsed = d.status === 'LAPSED' && can(user.actor, 'recovery.open', { branchId: d.branchId });
  const [liveCase, rules] = lapsed ? await Promise.all([liveRecoveryCaseOf(getDb(), d.loanId), recoveryRules(getDb())]) : [null, null];
  const format = await getFormatter();
  const when = (x: Date) => format.dateTime(x, { dateStyle: 'medium', timeStyle: 'short' });
  const branch = { branchId: d.branchId };
  const live = d.status === 'OPEN' || d.status === 'AWAITING_APPROVAL';
  const row = (label: string, value: React.ReactNode) => <div className="contents"><dt className="text-muted">{label}</dt><dd className="tabular-nums">{value}</dd></div>;
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <PageHeader title={`${d.ref} · ${d.loanNo}`} subtitle={`${d.customerName} · ${t('detail.raised', { when: when(d.raisedAt) })}`}
        actions={<Link href={`/loans/${d.loanId}`} className={buttonClass('secondary')}>{t('detail.openLoan')}</Link>} />
      <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
        <Badge tone={live ? 'warn' : d.status === 'LAPSED' ? 'danger' : 'ok'}>{t(`status.${d.status}`)}</Badge>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
          {row(t('detail.owed'), formatINR(d.owedPaise))}
          {row(t('detail.value'), formatINR(d.valuePaise))}
          {row(t('detail.ltv'), formatBps(d.ltvBps))}
          {row(t('detail.cure'), formatBps(d.cureLtvBps))}
          {row(t('detail.deadline'), d.deadline ? `${d.deadline}${d.secondNotice ? ` · ${t('detail.secondNotice')}` : ''}` : t('detail.noDeadline'))}
        </dl>
        <p className="text-sm">
          {d.grams ? t('detail.meet', { amount: formatINR(d.paymentPaise), grams: d.grams, gold: formatINR(d.goldValuePaise) })
            : t('detail.meetNoGrams', { amount: formatINR(d.paymentPaise), gold: formatINR(d.goldValuePaise) })}
        </p>
        {d.closedAt && <p className="text-sm text-muted">{t('detail.closed', { when: when(d.closedAt) })}</p>}
      </section>

      {d.status === 'AWAITING_APPROVAL' && can(user.actor, 'marginCall.approve', branch) && (
        <section className="space-y-2 rounded-xl border border-line bg-surface p-4">
          <h2 className="font-semibold">{t('detail.approve')}</h2>
          <ApproveNoticeButton id={d.id} />
        </section>
      )}

      {d.status === 'OPEN' && (
        <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
          <h2 className="font-semibold">{t('detail.notice', { language: d.language === 'ta' ? 'தமிழ்' : 'English' })}</h2>
          {d.message ? <p lang={d.language} className="whitespace-pre-wrap rounded-lg bg-canvas p-3 text-sm">{d.message}</p> : <Alert tone="warn">{t('detail.templateMissing')}</Alert>}
          <p className="text-sm text-muted">{d.noticeSentAt ? t('detail.sent', { when: when(d.noticeSentAt) }) : t('detail.notSent')}</p>
          {can(user.actor, 'marginCall.send', branch) && d.message && (
            <div className="flex flex-wrap items-start gap-3">
              {d.mobile ? (
                <a href={`https://wa.me/91${d.mobile}?text=${encodeURIComponent(d.message)}`} target="_blank" rel="noreferrer" className={buttonClass('primary')}>{t('detail.whatsapp')}</a>
              ) : <Alert tone="warn">{t('detail.noPhone')}</Alert>}
              {!d.noticeSentAt && <MarkSentButton id={d.id} />}
            </div>
          )}
        </section>
      )}

      {d.status === 'OPEN' && d.extension && can(user.actor, 'marginCall.extend', branch) && user.actor.roles.includes(d.extension.by) && d.extension.leftDays > 0 && (
        <section className="space-y-2 rounded-xl border border-line bg-surface p-4">
          <h2 className="font-semibold">{t('detail.extend')}</h2>
          <p className="text-sm text-muted">{t('detail.extendLeft', { days: d.extension.leftDays, by: t(`settings.${d.extension.by}`) })}</p>
          <ExtendForm id={d.id} maxDays={d.extension.leftDays} />
        </section>
      )}

      {lapsed && (
        <section className="space-y-2 rounded-xl border border-line bg-surface p-4">
          <h2 className="font-semibold">{tr('open.title')}</h2>
          {liveCase ? (
            <Link href={`/collection/recovery/${liveCase.id}`} className="text-accent underline underline-offset-2">{tr('open.live', { ref: liveCase.ref, status: tr(`status.${liveCase.status}`) })}</Link>
          ) : rules!.missing.length > 0 ? <Alert tone="warn">{tr('open.rulesMissing', { names: rules!.missing.join(', ') })}</Alert>
            : user.actor.roles.includes(rules!.opening!.by) ? (
              <>
                <p className="text-sm text-muted">{tr('open.help', { by: rules!.opening!.by, scope: rules!.opening!.scope })}</p>
                <OpenRecoveryForm loanId={d.loanId} marginCallId={d.id} />
              </>
            ) : <p className="text-sm text-muted">{tr('open.help', { by: rules!.opening!.by, scope: rules!.opening!.scope })}</p>}
        </section>
      )}

      {d.extensions.length > 0 && (
        <section className="space-y-2 rounded-xl border border-line bg-surface p-4">
          <h2 className="font-semibold">{t('detail.extensions')}</h2>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {d.extensions.map((x) => <li key={x.id}>{t('detail.extensionLine', { from: x.fromDeadline, to: x.toDeadline, days: x.days, by: x.byName, reason: x.reason })}</li>)}
          </ul>
        </section>
      )}
    </div>
  );
}
