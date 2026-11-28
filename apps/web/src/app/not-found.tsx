import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { buttonClass } from '@mmgc/ui';
import { ErrorScreen } from '@/components/error-screen';

/** Unknown address, or a page this person may not open (a missing permission shows 404 on purpose). */
export default async function NotFound() {
  const t = await getTranslations('errors');
  return (
    <ErrorScreen title={t('notFoundTitle')} body={t('notFoundBody')}>
      <Link href="/" className={buttonClass()}>{t('goHome')}</Link>
    </ErrorScreen>
  );
}
