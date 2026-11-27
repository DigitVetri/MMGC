import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { requireUser } from '@/server/session';
import { MfaForm } from './mfa-form';

export default async function MfaPage() {
  const user = await requireUser({ allowPending: true });
  if (!user.staff.totpEnabled) redirect(user.staff.pinIsStarter ? '/account/pin' : '/account/2fa');
  if (user.mfaVerified) redirect('/');
  const t = await getTranslations('auth');
  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <div className="w-full max-w-sm space-y-6">
        <div>
          <h1 className="font-serif text-2xl">{t('mfaTitle')}</h1>
          <p className="text-sm text-muted">{t('mfaHint', { name: user.staff.name })}</p>
        </div>
        <MfaForm />
      </div>
    </main>
  );
}
