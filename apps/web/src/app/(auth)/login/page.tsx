import Image from 'next/image';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getCurrentUser } from '@/server/session';
import { LoginForm } from './login-form';
import { PasskeyButton } from './passkey-button';

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const user = await getCurrentUser();
  if (user && !user.staff.pinIsStarter && (!user.mfaRequired || user.mfaVerified)) redirect('/');
  const { next } = await searchParams;
  const t = await getTranslations('auth');
  return (
    <main className="grid min-h-dvh lg:grid-cols-2">
      <section className="hidden flex-col justify-between bg-navy p-10 text-on-navy lg:flex">
        <div className="flex items-center gap-3">
          <Image src="/brand/mmgc-mark-192.png" alt="" width={44} height={44} priority />
          <span className="font-serif text-xl">MMGC-360</span>
        </div>
        <div className="max-w-md space-y-4">
          <h1 className="font-serif text-4xl leading-tight">{t('heroTitle')}</h1>
          <p className="opacity-80">{t('heroBody')}</p>
        </div>
        <p className="text-sm opacity-70">{t('heroFoot')}</p>
      </section>
      <section className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-6">
          <div className="flex items-center gap-3 lg:hidden">
            <Image src="/brand/mmgc-mark-192.png" alt="" width={40} height={40} priority />
            <span className="font-serif text-xl">MMGC-360</span>
          </div>
          <div>
            <h2 className="font-serif text-2xl">{t('welcome')}</h2>
            <p className="text-sm text-muted">{t('signInHint')}</p>
          </div>
          <LoginForm next={next ?? ''} />
          <PasskeyButton />
        </div>
      </section>
    </main>
  );
}
