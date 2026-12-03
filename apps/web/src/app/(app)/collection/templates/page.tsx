// Owner: Stage 6 track D. /collection/templates — the WhatsApp reminder texts per kind, Tamil and English side by side.
// DigitalVetri's drafts; an MD approves (a reminder goes only from an approved text). Changing a text = a new draft.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { MESSAGE_TEMPLATE_KINDS, TEMPLATE_FIELDS, renderTemplate } from '@mmgc/domain';
import { listTemplates } from '@mmgc/collection';
import { can } from '@mmgc/platform';
import { Badge, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { ApproveButton, DraftForm, WithdrawButton } from '../reminders/forms';

export const dynamic = 'force-dynamic';

const SAMPLE = { name: 'Selvi Murugan', loans: 'GRC 5970', amount: '₹6,750', dueDate: '10-12-2026', breakup: 'interest ₹6,500, penal ₹250', upiLink: 'upi://pay?pa=…', collector: 'Ravi', grams: '3.704 g' };

export default async function Page() {
  const user = await requireUser({ anyPermission: ['templates.edit', 'templates.approve'] });
  const t = await getTranslations('reminders');
  const rows = await listTemplates(getDb(), user.actor);
  const canEdit = can(user.actor, 'templates.edit');
  const canApprove = can(user.actor, 'templates.approve');
  const fields = TEMPLATE_FIELDS.map((f) => `{${f}}`).join(' ');
  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title={t('templates.title')} subtitle={t('templates.subtitle')} actions={<Link href="/collection/reminders" className={buttonClass('secondary')}>{t('links.queue')}</Link>} />
      {MESSAGE_TEMPLATE_KINDS.map((kind) => (
        <section key={kind} className="space-y-3 rounded-xl border border-line bg-surface p-4">
          <h2 className="font-serif text-lg">{t(`kind.${kind}` as never)}</h2>
          <div className="grid gap-4 lg:grid-cols-2">
            {(['ta', 'en'] as const).map((lang) => {
              const versions = rows.filter((r) => r.t.kind === kind && r.t.language === lang);
              const live = versions.find((v) => v.t.status === 'APPROVED');
              const draft = versions.find((v) => v.t.status === 'DRAFT');
              const shown = draft ?? live;
              return (
                <div key={lang} className="space-y-2">
                  <h3 className="text-sm font-medium">{t(`templates.lang.${lang}`)}</h3>
                  {live ? (
                    <div className="space-y-1">
                      <Badge tone="ok">{t('templates.live', { version: live.t.version, by: live.approver ?? '—' })}</Badge>
                      <p lang={lang} className="whitespace-pre-wrap rounded-lg bg-canvas p-3 text-sm">{renderTemplate(live.t.body, SAMPLE)}</p>
                      {canApprove && <WithdrawButton id={live.t.id} />}
                    </div>
                  ) : <Badge tone="warn">{t('templates.noneLive')}</Badge>}
                  {draft && (
                    <div className="space-y-1">
                      <Badge tone="neutral">{t('templates.draft', { version: draft.t.version })}</Badge>
                      <p lang={lang} className="whitespace-pre-wrap rounded-lg border border-dashed border-line p-3 text-sm">{renderTemplate(draft.t.body, SAMPLE)}</p>
                      {canApprove && <div className="flex flex-wrap gap-2"><ApproveButton id={draft.t.id} /><WithdrawButton id={draft.t.id} /></div>}
                    </div>
                  )}
                  {canEdit && <details><summary className="inline-flex min-h-11 cursor-pointer items-center text-sm">{t('templates.edit')}</summary><DraftForm kind={kind} language={lang} body={shown?.t.body ?? ''} fields={fields} /></details>}
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
