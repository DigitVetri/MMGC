'use client';
import { NextIntlClientProvider, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { buttonClass } from '@mmgc/ui';
import messages from '../../messages/en.json';

/** Branded full-page message used by the error and not-found boundaries. */
export function ErrorScreen({ title, body, children }: { title: string; body: string; children?: ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-canvas p-6 text-ink">
      <div className="w-full max-w-md space-y-4 rounded-xl border border-line bg-surface p-6 shadow-sm">
        <p className="font-serif text-lg text-gold-ink">MMGC-360</p>
        <h1 className="font-serif text-2xl">{title}</h1>
        <p className="text-sm text-muted">{body}</p>
        {children}
      </div>
    </main>
  );
}

/** Body of a crashed page. Never shows the error text itself (it may hold internal details); shows the digest for IT. */
export function ErrorScreenContent({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations('errors');
  return (
    <ErrorScreen title={t('title')} body={t('body')}>
      {error.digest && <p className="text-xs text-muted tabular-nums">{t('reference', { digest: error.digest })}</p>}
      <div className="flex flex-wrap gap-3">
        <button type="button" onClick={reset} className={buttonClass()}>{t('tryAgain')}</button>
        {/* A plain link (full page load) so a broken client state cannot get in the way. */}
        <a href="/" className={buttonClass('secondary')}>{t('goHome')}</a>
      </div>
    </ErrorScreen>
  );
}

/** For global-error.tsx, which replaces the root layout and so has no message provider of its own. */
export function GlobalErrorBody({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Kolkata">
      <ErrorScreenContent error={error} reset={reset} />
    </NextIntlClientProvider>
  );
}
