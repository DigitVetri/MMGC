import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { requireUser } from '@/server/session';
import { PinForm } from './pin-form';

export default async function PinPage() {
  const user = await requireUser({ allowPending: true });
  if (user.staff.totpEnabled && !user.mfaVerified) redirect('/login/2fa');
  const t = await getTranslations('account');
  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <div className="w-full max-w-sm space-y-6">
        <div>
          <h1 className="font-serif text-2xl">{t('pinTitle')}</h1>
          <p className="text-sm text-muted">{user.staff.pinIsStarter ? t('pinStarterHint') : t('pinHint')}</p>
        </div>
        <PinForm starter={user.staff.pinIsStarter} />
      </div>
    </main>
  );
}
