// Stage 9 · A: /hr/employees/[code] — one record; identity numbers masked (HR reveals with a reason); bank account checked
// by a second person; the MD links the login.
import { getTranslations } from 'next-intl/server';
import { employeeDetail } from '@mmgc/hrms';
import { can } from '@mmgc/platform';
import { sql } from '@mmgc/db';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { LinkLoginForm, RevealForm, StoreSecretForm, VerifyBankForm } from '../forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';

export default async function EmployeePage({ params }: { params: Promise<{ code: string }> }) {
  const user = await requireUser({ permission: 'hr.employees.view' });
  const t = await getTranslations('hr.employees');
  const { code } = await params;
  const db = getDb();
  const { employee: e, secrets } = await employeeDetail(db, user.actor, decodeURIComponent(code));
  const logins = !e.staff_id && can(user.actor, 'hr.employees.linkLogin')
    ? ((await db.execute(sql`SELECT s.id, s.name FROM staff s WHERE s.active AND NOT EXISTS (SELECT 1 FROM employees x WHERE x.staff_id = s.id) ORDER BY s.name`)).rows as { id: string; name: string }[])
    : [];
  const row = (k: string, v: string | null | undefined) => <p><span className="text-muted">{t(k)}: </span>{v || '—'}</p>;
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <PageHeader title={`${e.code} · ${e.full_name}`} subtitle={`${e.designation} · ${e.department} · ${e.branch}`} />
      <section className={`${card} grid gap-1 text-sm sm:grid-cols-2`}>
        {row('status.label', t(`status.${e.status}`))}{row('joinDate', e.join_date)}{row('mobile', e.mobile)}{row('head', e.head)}
        {row('fields.presentAddress', e.present_address)}{row('fields.emergencyContactName', e.emergency_contact_name)}{row('fields.emergencyContactPhone', e.emergency_contact_phone)}
        {row('login', e.login)}
      </section>
      {!e.staff_id && can(user.actor, 'hr.employees.linkLogin') && <section className={card}><h2 className="text-base font-semibold">{t('link')}</h2><p className="text-xs text-muted">{t('linkHint')}</p><LinkLoginForm employeeId={e.id!} code={e.code!} logins={logins} /></section>}
      <section className={card}>
        <h2 className="text-base font-semibold">{t('numbers')}</h2>
        <ul className="divide-y divide-line text-sm">
          {secrets.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>{t(`kinds.${s.kind}`)} ···· {s.last4}{s.ifsc ? ` · ${s.ifsc}` : ''}</span>
              <span className="flex flex-wrap items-center gap-2">
                {s.kind === 'BANK_ACCOUNT' && (s.verified ? <Badge tone="ok">{t('checkedBy', { name: s.verified })}</Badge>
                  : can(user.actor, 'hr.secrets.verify') && s.added_by !== user.actor.staffId ? <VerifyBankForm secretId={s.id} code={e.code!} /> : <Badge tone="warn">{t('toCheck')}</Badge>)}
                {can(user.actor, 'hr.secrets.reveal') && <RevealForm secretId={s.id} />}
              </span>
            </li>
          ))}
        </ul>
        {can(user.actor, 'hr.employees.manage') && e.status !== 'EXITED' && <StoreSecretForm employeeId={e.id!} code={e.code!} />}
      </section>
    </div>
  );
}
