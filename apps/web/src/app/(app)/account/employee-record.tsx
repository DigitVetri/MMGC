// Stage 9 · A: the signed-in person's employee record on /account; changes go to HR.
import { getTranslations } from 'next-intl/server';
import { myEmployeeRecord } from '@mmgc/hrms';
import type { Actor } from '@mmgc/platform';
import { Badge, Card, CardBody, CardHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { RequestChangeForm } from '../hr/employees/forms';

export async function EmployeeRecord({ actor }: { actor: Actor }) {
  const r = await myEmployeeRecord(getDb(), actor);
  if (!r) return null;
  const t = await getTranslations('hr.employees');
  const e = r.employee;
  return (
    <Card>
      <CardHeader title={t('myRecord', { code: e.code })} />
      <CardBody className="space-y-3 text-sm">
        <p>{e.designation} · {e.department} · {t('joined', { date: e.joinDate })}</p>
        <p>{t('mobile')}: {e.mobile} · {t('fields.emergencyContactName')}: {e.emergencyContactName ?? '—'} · {t('fields.emergencyContactPhone')}: {e.emergencyContactPhone ?? '—'}</p>
        {r.pending.map((p) => <p key={p.id}><Badge tone="warn">{t('waiting')}</Badge> {t(`fields.${p.field}`)} → {p.newValue}</p>)}
        <p className="text-xs text-muted">{t('selfHint')}</p>
        <RequestChangeForm />
      </CardBody>
    </Card>
  );
}
