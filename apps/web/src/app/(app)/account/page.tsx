import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { listPasskeys } from '@mmgc/platform';
import { Badge, Card, CardBody, CardHeader, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { EmployeeRecord } from './employee-record';
import { Passkeys } from './passkeys';

export default async function AccountPage() {
  const user = await requireUser();
  const t = await getTranslations();
  const items = await listPasskeys(getDb(), user.staff.id);
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title={t('account.profileTitle')} subtitle={`${user.staff.name} · ${user.staff.mobile}`} />
      <Card>
        <CardHeader title={t('staff.roles')} />
        <CardBody className="flex flex-wrap gap-2">
          {user.roles.map((r) => <Badge key={r} tone="navy">{t(`roles.${r}`)}</Badge>)}
        </CardBody>
      </Card>
      <EmployeeRecord actor={user.actor} />
      <Card>
        <CardHeader title={t('account.changePin')} actions={<Link href="/account/pin" className={buttonClass('secondary', 'sm')}>{t('account.changePin')}</Link>} />
        <CardBody>
          <p className="text-sm">
            {t('account.twoStep')}: {user.staff.totpEnabled ? <Badge tone="ok">{t('account.twoStepOn')}</Badge> : <Badge>{t('account.twoStepOff')}</Badge>}
          </p>
        </CardBody>
      </Card>
      <Card>
        <CardHeader title={t('account.passkeysTitle')} />
        <CardBody>
          <Passkeys items={items.map((p) => ({ id: p.id, deviceName: p.deviceName, lastUsedAt: p.lastUsedAt?.toISOString() ?? null }))} />
        </CardBody>
      </Card>
    </div>
  );
}
