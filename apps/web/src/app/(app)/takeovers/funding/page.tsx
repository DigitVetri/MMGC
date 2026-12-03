// Owner: Stage 5 track D. /takeovers/funding — every funded takeover: expected vs repaid, late first.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { listFundings } from '@mmgc/takeovers';
import { Badge, Card, CardBody, CardHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';

export default async function Page() {
  const user = await requireUser({ anyPermission: ['takeoverFunding.manage', 'takeoverFunding.repayment.record'] });
  const t = await getTranslations('takeoverFunding');
  const rows = (await listFundings(getDb(), user.actor, {})).sort((a, b) => Number(b.status === 'LATE') - Number(a.status === 'LATE'));
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      <p className="text-sm text-muted">{t('subtitle')}</p>
      <Card>
        <CardHeader title={t('listTitle')} />
        <CardBody>
          {rows.length === 0 ? <p className="text-sm text-muted">{t('none')}</p> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-left"><th className="py-2">{t('col.takeover')}</th><th>{t('col.lender')}</th><th>{t('col.expected')}</th><th>{t('col.on')}</th><th>{t('col.repaid')}</th><th>{t('col.status')}</th></tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className="border-t border-border">
                      <td className="py-2"><Link className="font-mono underline" href={`/takeovers/${r.takeoverId}`}>{r.takeoverRef}</Link></td>
                      <td>{r.newLenderName}</td><td>{formatINR(r.expectedPaise)}</td><td>{r.expectedOn}</td><td>{formatINR(r.repaidPaise)}</td>
                      <td><Badge tone={r.status === 'LATE' ? 'danger' : r.status === 'REPAID' ? 'ok' : 'neutral'}>{t(`status.${r.status}`)}</Badge></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
