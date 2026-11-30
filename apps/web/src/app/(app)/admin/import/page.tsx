import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { listImportBatches } from '@mmgc/imports';
import { Badge, Card, CardBody, CardHeader, EmptyState, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { STATUS_TONE } from './_lib/status';
import { UploadForm } from './upload-form';

export default async function ImportPage() {
  const user = await requireUser({ permission: 'import.run' });
  const t = await getTranslations('import');
  const tc = await getTranslations('common');
  const format = await getFormatter();
  const batches = await listImportBatches(getDb(), user.actor);
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <Card>
        <CardHeader title={t('upload.title')} />
        <CardBody><UploadForm /></CardBody>
      </Card>
      <Card>
        <CardHeader title={t('list.title')} />
        {batches.length === 0 ? (
          <EmptyState title={t('list.empty')} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-cards>
              <thead className="bg-sunken text-left text-xs uppercase text-muted">
                <tr>
                  <th className="px-3 py-2">{tc('number')}</th><th className="px-3 py-2">{t('list.file')}</th>
                  <th className="px-3 py-2">{t('list.status')}</th><th className="px-3 py-2">{t('list.uploadedBy')}</th>
                  <th className="px-3 py-2">{t('list.uploadedAt')}</th><th className="px-3 py-2"><span className="sr-only">{t('list.open')}</span></th>
                </tr>
              </thead>
              <tbody>
                {batches.map((b, i) => (
                  <tr key={b.id} className="border-t border-line" data-row-id={b.id}>
                    <td data-label={tc('number')} className="px-3 py-2 tabular-nums text-muted">{i + 1}</td>
                    <td data-label={t('list.file')} className="px-3 py-2 break-all">{b.fileName}</td>
                    <td data-label={t('list.status')} className="px-3 py-2"><Badge tone={STATUS_TONE[b.status]}>{t(`status.${b.status}`)}</Badge></td>
                    <td data-label={t('list.uploadedBy')} className="px-3 py-2">{b.uploadedByName}</td>
                    <td data-label={t('list.uploadedAt')} className="px-3 py-2 whitespace-nowrap">{format.dateTime(b.uploadedAt, { dateStyle: 'medium', timeStyle: 'short' })}</td>
                    <td className="px-3 py-2 text-right">
                      <Link href={`/admin/import/${b.id}`} className="inline-flex min-h-11 items-center text-accent underline-offset-2 hover:underline sm:min-h-0" aria-label={t('list.openFile', { file: b.fileName })}>
                        {t('list.open')}
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
