// Stage 7 · D: /investments/new — Investment records money an investor sent (a new investment each time — DV 7.196),
// with the terms in force; Accounts confirms it against the bank (and an MD first when the amount or rate needs one).
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { investmentMoneyAccounts, listInvestors } from '@mmgc/funding';
import { getSetting } from '@mmgc/platform';
import { Alert, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { RecordInvestmentForm } from '../../investors/forms';

export const dynamic = 'force-dynamic';

export default async function NewInvestmentPage({ searchParams }: { searchParams: Promise<{ investor?: string }> }) {
  const user = await requireUser({ permission: 'investments.record' });
  const t = await getTranslations('investors');
  const db = getDb();
  const want = (await searchParams).investor;
  const [all, accounts, terms, rates, approval] = await Promise.all([
    listInvestors(db, user.actor), investmentMoneyAccounts(db, user.actor), getSetting(db, 'investments.terms'), getSetting(db, 'investments.rates'), getSetting(db, 'investments.approvalLimits'),
  ]);
  const ready = all.filter((v) => v.status === 'ACTIVE' && v.kycVerified && (!want || v.id === want));
  const missing = [terms === null && t('missingTerms'), rates === null && t('missingRates'), approval === null && t('missingApproval')].filter(Boolean) as string[];
  const cardHint = rates === null ? null : rates.mode === 'NEGOTIATED' ? t('rateNegotiated')
    : t('rateCard', { rows: rates.card.map((r) => `${(r.rateBpsPerYear / 100).toFixed(2)} % from ₹${(BigInt(r.minAmountPaise) / 100n).toString()} / ${r.minMonths} m`).join('; '), mode: t(`rateMode_${rates.mode}`) });
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <PageHeader title={t('record')} subtitle={t('recordSubtitle')} />
      <Link className="text-sm text-accent underline-offset-2 hover:underline" href="/investments">{t('investmentsTitle')}</Link>
      {missing.length > 0 ? <Alert tone="warn">{t('settingsMissing', { list: missing.join(', ') })}</Alert>
        : ready.length === 0 ? <Alert tone="warn">{t('noReadyInvestor')}</Alert>
        : <section className="rounded-xl border border-line bg-surface p-4">
            <RecordInvestmentForm investors={ready.map((v) => ({ id: v.id, label: `${v.fullName} · ${v.ref}` }))} accounts={accounts} tenures={terms!.tenureMonths} frequencies={terms!.frequencies} cardHint={cardHint} />
          </section>}
    </div>
  );
}
