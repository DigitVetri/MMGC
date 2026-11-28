'use client';
// Owner: T1. Read-only view of what an Aadhaar Secure QR contained (reusable by the registration wizard).
import { useTranslations } from 'next-intl';
import { maskAadhaar } from '@mmgc/domain';
import { Badge } from '@mmgc/ui';
import type { AadhaarScanResult } from './scan-types';

type Ok = Extract<AadhaarScanResult, { ok: true }>;

export function AadhaarScanSummary({ result }: { result: Ok }) {
  const t = useTranslations('aadhaar');
  const d = result.data;
  const none = t('summary.notGiven');
  const rows: [string, string][] = [
    [t('summary.name'), d.name || none],
    [t('summary.aadhaar'), maskAadhaar(d.aadhaarLast4)],
    [t('summary.dob'), d.dob ?? (d.yearOfBirth !== null ? String(d.yearOfBirth) : none)],
    [t('summary.gender'), d.gender ? t(`gender.${d.gender}`) : none],
    [t('summary.careOf'), d.careOf || none],
    [t('summary.address'), d.address || none],
    [t('summary.pincode'), d.pincode || none],
    [t('summary.format'), d.version ?? t('summary.formatOld')],
    [t('summary.source'), t(`summary.source${result.source}`)],
  ];
  return (
    <section aria-labelledby="aadhaar-summary-heading" className="space-y-3 rounded-xl border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="aadhaar-summary-heading" className="font-serif text-lg text-ink">{t('summary.title')}</h2>
        <Badge tone={result.status === 'VERIFIED' ? 'ok' : 'warn'}>{t(`summary.status${result.status}`)}</Badge>
      </div>
      <div className="flex flex-col gap-4 sm:flex-row">
        <div className="shrink-0">
          {result.photo ? (
            <img src={result.photo.dataUrl} alt={t('summary.photoAlt', { name: d.name })} className="h-40 w-32 rounded-lg border border-line object-cover" />
          ) : (
            <p className="max-w-48 text-sm text-muted">{result.photoFailed ? t('summary.photoFailed') : result.status === 'UNVERIFIED' ? t('summary.photoUnverified') : t('summary.noPhoto')}</p>
          )}
        </div>
        <dl className="grid min-w-0 flex-1 grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted">{k}</dt>
              <dd className="break-words text-ink tabular-nums">{v}</dd>
            </div>
          ))}
          {result.mobileMatch && (
            <div className="contents">
              <dt className="text-muted">{t('summary.mobile')}</dt>
              <dd>
                <Badge tone={result.mobileMatch === 'MATCH' ? 'ok' : result.mobileMatch === 'NO_MATCH' ? 'danger' : 'neutral'}>
                  {t(`mobileMatch.${result.mobileMatch}`)}
                </Badge>
              </dd>
            </div>
          )}
        </dl>
      </div>
    </section>
  );
}
