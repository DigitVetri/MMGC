'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Alert } from '@mmgc/ui';
import type { ImportJob } from '../_lib/job-registry';

/** Shows a running import step (and refreshes the page every 2 s until it ends), or the last step's outcome. */
export function JobStatus({ job, serverNow }: { job: ImportJob; serverNow: number }) {
  const t = useTranslations('import');
  const router = useRouter();
  const [elapsed, setElapsed] = useState(Math.max(0, Math.round((serverNow - job.startedAt) / 1000)));
  useEffect(() => {
    if (job.state !== 'running') return;
    const tick = setInterval(() => setElapsed((s) => s + 1), 1000);
    const poll = setInterval(() => router.refresh(), 2000);
    return () => { clearInterval(tick); clearInterval(poll); };
  }, [job.state, router]);
  if (job.state === 'running') {
    return (
      <div role="status" aria-live="polite">
        <Alert tone="info">
          <span className="font-medium">{t(`job.running.${job.kind}`)}</span> {t('job.elapsed', { seconds: elapsed })}
        </Alert>
      </div>
    );
  }
  return (
    <div role="status" aria-live="polite">
      <Alert tone={job.state === 'done' ? 'ok' : 'danger'}>{t(`job.doneTitle.${job.kind}`)}: {job.message}</Alert>
    </div>
  );
}
