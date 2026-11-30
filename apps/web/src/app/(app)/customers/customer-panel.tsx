import { getTranslations } from 'next-intl/server';
import type { CustomerDetail } from '@mmgc/customers';
import { getSetting } from '@mmgc/platform';
import { getDb } from '@/server/db';
import { formatDateIN } from './format';
import { CustomerDetailsEditor, PhonesEditor } from './edit/edit-forms';
import { MarketingConsent } from './marketing-consent';
import { RevealKyc } from './reveal-kyc';

/**
 * T2's customer details inside the Customer 360 overview (page and side panel): personal details, masked KYC numbers
 * with the audited reveal for Compliance, and the WhatsApp offers consent. The 360's header strip already shows the
 * CID, branch, masked Aadhaar with its QR status, phones and risk flags, so they are not repeated here.
 */
export async function CustomerDetailsSection({
  customer: c, canReveal, canEdit, headingLevel,
}: { customer: CustomerDetail; canReveal: boolean; canEdit: boolean; headingLevel: 3 | 4 }) {
  const t = await getTranslations('customers');
  const { phonesPerCustomer } = await getSetting(getDb(), 'customers.limits');
  const H = headingLevel === 3 ? 'h3' : 'h4';
  const kycLabel = (kind: string) => t(`kycKinds.${kind}`);
  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <H className="font-serif text-lg text-ink">{t('detail.title')}</H>
        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
          <Item label={t('detail.nickname')} value={c.nickname} />
          <Item label={t('detail.dob')} value={formatDateIN(c.dob)} />
          <Item label={t('detail.gender')} value={c.gender ? t(`genders.${c.gender}`) : null} />
          <Item label={t('detail.careOf')} value={c.careOf} />
          <Item label={t('detail.address')} value={[c.address, c.pincode].filter(Boolean).join(' – ')} wide />
        </dl>
        {canEdit && (
          <CustomerDetailsEditor
            customer={{
              id: c.id, version: c.version, fullName: c.fullName, nickname: c.nickname, careOf: c.careOf, dob: c.dob, gender: c.gender,
              address: c.address, pincode: c.pincode, preferredLanguage: c.preferredLanguage, aadhaarQrStatus: c.aadhaarQrStatus,
            }}
          />
        )}
      </section>

      {canEdit && (
        <section className="space-y-2">
          <H className="font-serif text-lg text-ink">{t('edit.phonesTitle')}</H>
          <PhonesEditor
            customerId={c.id} version={c.version} maxPhones={phonesPerCustomer}
            phones={c.phones.map((p) => ({ id: p.id, phone: p.phone, label: p.label, isPrimary: p.isPrimary, whatsapp: p.whatsapp }))}
          />
        </section>
      )}

      <MarketingConsent
        key={c.id} customerId={c.id} optIn={c.marketing.optIn} canEdit={canEdit} headingLevel={headingLevel}
        since={c.marketing.at ? formatDateIN(c.marketing.at.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })) : null}
      />

      <section className="space-y-2">
        <H className="font-serif text-lg text-ink">{t('detail.kyc')}</H>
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
