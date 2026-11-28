'use client';
import { useEffect } from 'react';
import { ErrorScreenContent } from '@/components/error-screen';

/** Shown when a page crashes. The root layout (and its message provider) is still in place. */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('[page] unexpected error', error.digest ?? '');
  }, [error]);
  return <ErrorScreenContent error={error} reset={reset} />;
}
