import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Alert, buttonClass } from '@mmgc/ui';
import { requireUser } from '@/server/session';
import { TotpSetup } from './totp-setup';

export default async function TotpPage() {
  const user = await requireUser({ allowPending: true });
  if (user.staff.totpEnabled && !user.mfaVerified) redirect('/login/2fa');
  if (user.staff.pinIsStarter) redirect('/account/pin');
  const t = await getTranslations('account');
  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <div className="w-full max-w-md space-y-6">
        <div>
          <h1 className="font-serif text-2xl">{t('totpTitle')}</h1>
          <p className="text-sm text-muted">{t('totpIntro')}</p>
        </div>
        {user.staff.totpEnabled ? (
          <div className="space-y-4">
            <Alert tone="ok">{t('totpAlreadyOn')}</Alert>
            <Link href="/" className={buttonClass('primary', 'md', 'w-full')}>{t('goHome')}</Link>
          </div>
        ) : (
          <TotpSetup />
        )}
      </div>
    </main>
  );
}
