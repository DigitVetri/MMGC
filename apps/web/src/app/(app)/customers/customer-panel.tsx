import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import type { CustomerDetail } from '@mmgc/customers';
import { Badge, buttonClass } from '@mmgc/ui';
import { formatDateIN } from './format';
import { MarketingConsent } from './marketing-consent';
import { RevealKyc } from './reveal-kyc';

/**
 * Default body of the customers side panel (T2 shell). T4's Customer 360 replaces this in page.tsx — the slot is the
 * `children` of <CustomersBrowser>, rendered for `?open=<CID>` with the CustomerDetail already loaded.
 */
export async function CustomerPanelSummary({ customer: c, canReveal, canEdit }: { customer: CustomerDetail; canReveal: boolean; canEdit: boolean }) {
  const t = await getTranslations('customers');
  const kycLabel = (kind: string) => t(`kycKinds.${kind}`);
  return (
    <div className="space-y-6">
      {/* Phones: the panel header hides "Open full page", so offer it here (the 360 is a full page on phones). */}
      <Link href={`/customers/${c.cid}`} className={buttonClass('secondary', 'sm', 'w-full sm:hidden')}>{t('openFullPage')}</Link>
      {c.riskFlags.length > 0 && (
        <div className="flex flex-wrap gap-1" aria-label={t('risk')}>
          {c.riskFlags.map((f) => <Badge key={f} tone="warn">{t(`riskFlags.${f}`)}</Badge>)}
        </div>
      )}
      <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
        <Item label={t('cid')} value={c.cid} />
        <Item label={t('sno')} value={c.legacySno} />
        <Item label={t('branch')} value={c.branchName} />
        <Item label={t('detail.nickname')} value={c.nickname} />
        <Item label={t('detail.dob')} value={formatDateIN(c.dob)} />
        <Item label={t('detail.gender')} value={c.gender ? t(`genders.${c.gender}`) : null} />
        <Item label={t('detail.careOf')} value={c.careOf} />
        <Item label={t('detail.language')} value={t(`languages.${c.preferredLanguage}`)} />
        <Item label={t('detail.address')} value={[c.address, c.pincode].filter(Boolean).join(' – ')} wide />
        <Item label={t('detail.aadhaar')} value={c.aadhaarMasked ? `${c.aadhaarMasked} · ${t(`qrStatus.${c.aadhaarQrStatus}`)}` : t(`qrStatus.${c.aadhaarQrStatus}`)} />
        <Item label={t('detail.referral')} value={c.referralPartner?.name ?? null} />
      </dl>

      <section className="space-y-2">
        <h3 className="font-serif text-lg">{t('detail.phones')}</h3>
        <ul className="divide-y divide-line rounded-lg border border-line">
          {c.phones.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
              <a href={`tel:+91${p.phone}`} className="inline-flex min-h-11 items-center font-medium tabular-nums text-accent underline sm:min-h-0">{p.phone}</a>
              {p.label && <span className="text-muted">{p.label}</span>}
              {p.isPrimary && <Badge tone="navy">{t('detail.primary')}</Badge>}
              {p.whatsapp && <Badge tone="ok">{t('detail.whatsapp')}</Badge>}
              <Badge tone={p.aadhaarMatch === 'MATCH' ? 'ok' : p.aadhaarMatch === 'NO_MATCH' ? 'danger' : 'neutral'}>{t(`mobileMatch.${p.aadhaarMatch}`)}</Badge>
            </li>
          ))}
        </ul>
      </section>

      <MarketingConsent
        key={`${c.id}:${c.version}`} customerId={c.id} optIn={c.marketing.optIn} canEdit={canEdit}
        since={c.marketing.at ? formatDateIN(c.marketing.at.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })) : null}
      />

      <section className="space-y-2">
        <h3 className="font-serif text-lg">{t('detail.kyc')}</h3>
        {c.kyc.length === 0 ? (
          <p className="text-sm text-muted">{t('detail.noKyc')}</p>
        ) : (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {c.kyc.map((k) => (
              <li key={k.id} className="space-y-1 px-3 py-2 text-sm">
                <p className="text-xs uppercase tracking-wide text-muted">
                  {kycLabel(k.kind)}{k.kind === 'BANK_ACCOUNT' && (k.bankName || k.ifsc) ? ` · ${[k.bankName, k.ifsc].filter(Boolean).join(' · ')}` : ''}
                </p>
                {canReveal ? (
                  <RevealKyc customerId={c.id} secretId={k.id} masked={k.masked} label={kycLabel(k.kind)} />
                ) : (
                  <p className="font-medium tabular-nums">{k.masked}</p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Item({ label, value, wide }: { label: string; value: string | null | undefined; wide?: boolean }) {
  return (
    <div className={wide ? 'sm:col-span-2' : undefined}>
      <dt className="text-xs uppercase tracking-wide text-muted">{label}</dt>
      <dd className="text-ink">{value || '—'}</dd>
    </div>
  );
}
