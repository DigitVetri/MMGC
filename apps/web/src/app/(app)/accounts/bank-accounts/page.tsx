// Owner: Stage 5 track B. /accounts/bank-accounts — MMGC's bank accounts with the "unavailable" switch and its reason
// (PO v6 stage5 Q1): an unavailable account is never offered for a payout and the DB refuses it.
import { getTranslations } from 'next-intl/server';
import { listBankAccounts } from '@mmgc/takeovers';
import { Badge, Card, CardBody, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { BankAccountToggle } from '../../takeovers/_b/views';

export const dynamic = 'force-dynamic';

export default async function Page() {
  const user = await requireUser({ permission: 'bankAccounts.setUnavailable' });
  const t = await getTranslations('takeoverPayouts');
  const rows = await listBankAccounts(getDb(), user.actor);
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title={t('bankAccountsTitle')} subtitle={t('bankAccountsSubtitle')} />
      <Card>
        <CardBody>
          {rows.length === 0 ? <p className="text-sm text-muted">{t('bank.none')}</p> : (
            <ul className="divide-y divide-line">
              {rows.map((a) => (
                <li key={a.id} className="space-y-2 py-3">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{a.name}</span>{a.last4 && <span className="font-mono">···{a.last4}</span>}
                    <Badge tone={a.unavailable ? 'danger' : 'ok'}>{a.unavailable ? t('bank.unavailable') : t('bank.available')}</Badge>
                    {a.unavailableReason && <span className="text-sm text-muted">{a.unavailableReason}</span>}
                  </p>
                  <BankAccountToggle accountId={a.id} unavailable={a.unavailable} />
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
