// Stage 7 · D: /investors/[id] — one investor: KYC (Compliance verifies), nominee, WhatsApp consent, the TDS profile
// (Accounts), holds, the payout account (two people) and their investments.
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { getInvestor } from '@mmgc/funding';
import { NotFoundError, can, getSetting } from '@mmgc/platform';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import {
  AddAccountForm, ClearHoldForm, ConsentForm, HoldForm, InvestorDeathForm, InvestorFilesForm, RetireAccountForm, TdsProfileForm, VerifyAccountForm, VerifyInvestorKycForm,
} from '../forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';
const link = 'text-accent underline-offset-2 hover:underline';

export default async function InvestorPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser({ permission: 'investors.view' });
  const t = await getTranslations('investors');
  const { id } = await params;
  const d = await getInvestor(getDb(), user.actor, id).catch((e) => { if (e instanceof NotFoundError) notFound(); throw e; });
  const v = d.investor;
  const a = user.actor;
  const openHolds = d.holds.filter((h) => !h.clearedAt);
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={`${v.fullName} · ${v.ref}`} subtitle={`${t(`relation_${v.relation}`)} · ${t(`form_${v.form}`)} · ${t(`status_${v.status}`)}`} />
      <p className="flex flex-wrap gap-4 text-sm">
        {can(a, 'investments.record') && v.status === 'ACTIVE' && v.kycVerifiedAt && <Link className={link} href={`/investments/new?investor=${v.id}`}>{t('recordFor')}</Link>}
        <Link className={link} href={`/investors/${v.id}/statement`}>{t('statement.open')}</Link>
      </p>
      {v.status === 'DECEASED' && <p className="text-sm text-danger">{t('death.recorded', { date: v.diedOn ?? '' })}</p>}

      <section className={card}>
        <h2 className="text-base font-semibold">{t('details')}</h2>
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <div><dt className="text-muted">{t('phone')}</dt><dd className="tabular-nums">{v.phone}</dd></div>
          <div><dt className="text-muted">{t('email')}</dt><dd>{v.email ?? '—'}</dd></div>
          <div><dt className="text-muted">{t('pan')}</dt><dd>{v.panLast4 ? `•••••${v.panLast4}` : '—'}</dd></div>
          <div><dt className="text-muted">{t('dateOfBirth')}</dt><dd>{v.dateOfBirth ?? '—'}</dd></div>
          <div><dt className="text-muted">{t('nominee')}</dt><dd>{v.nomineeName ? `${v.nomineeName} (${v.nomineeRelation})${v.nomineePhone ? ` · ${v.nomineePhone}` : ''}` : t('noNominee')}</dd></div>
          <div><dt className="text-muted">{t('enteredBy')}</dt><dd>{v.createdByName}</dd></div>
        </dl>
      </section>

      <section className={card}>
        <h2 className="text-base font-semibold">{t('kyc')}</h2>
        <p className="text-sm">{v.kycVerifiedAt ? <Badge tone="ok">{t('kycOk')}</Badge> : <Badge tone="warn">{t('kycPending')}</Badge>}</p>
        {v.kycFileKeys.length > 0 && <ul className="flex flex-wrap gap-3 text-sm">{v.kycFileKeys.map((_, i) => <li key={i}><a className={link} href={`/funding/files?investor=${v.id}&kind=kyc&n=${i + 1}`} target="_blank" rel="noreferrer">{t('kycFile', { n: i + 1 })}</a></li>)}</ul>}
        {can(a, 'investors.manage') && <InvestorFilesForm investorId={v.id} />}
        {can(a, 'investors.kyc.verify') && !v.kycVerifiedAt && v.kycFileKeys.length > 0 && <VerifyInvestorKycForm investorId={v.id} />}
      </section>

      <section className={card}>
        <h2 className="text-base font-semibold">{t('consent')}</h2>
        <p className="text-sm">{v.whatsappConsentAt ? t('consentGiven', { date: v.whatsappConsentAt.toISOString().slice(0, 10) }) : t('consentNone')}</p>
        {can(a, 'investors.manage') && <ConsentForm investorId={v.id} given={v.whatsappConsentAt !== null} />}
      </section>

      <section className={card}>
        <h2 className="text-base font-semibold">{t('tds')}</h2>
        <p className="text-sm">{t('tdsLine', { pan: t(`panStatus_${v.panStatus}`), rate: v.tdsRateBps === null ? t('ruleRate') : `${(v.tdsRateBps / 100).toFixed(2)} %`, form15: v.form15Fy ?? '—' })}
          {v.form15FileKey && <> · <a className={link} href={`/funding/files?investor=${v.id}&kind=form15`} target="_blank" rel="noreferrer">{t('form15File')}</a></>}</p>
        {v.lowerCertRateBps !== null && <p className="text-sm">{t('certLine', { rate: (v.lowerCertRateBps / 100).toFixed(2), from: v.lowerCertFrom ?? '', to: v.lowerCertTo ?? '' })}</p>}
        {can(a, 'investors.tds') && <TdsProfileForm investorId={v.id} value={{ panStatus: v.panStatus, rateBps: v.tdsRateBps, form15Fy: v.form15Fy, cert: v.lowerCertRateBps === null ? null : { rateBps: v.lowerCertRateBps, from: v.lowerCertFrom!, to: v.lowerCertTo! } }} />}
      </section>

      <section className={card}>
        <h2 className="text-base font-semibold">{t('holds')}</h2>
        {d.holds.length === 0 ? <p className="text-sm text-muted">{t('noHolds')}</p> : (
          <ul className="space-y-2 text-sm">{d.holds.map((h) => (
            <li key={h.id} className="space-y-1 border-t border-line pt-2">
              <p><Badge tone={h.clearedAt ? 'neutral' : 'warn'}>{t(`holdKind_${h.kind}`)}</Badge> {h.note} — {h.placedBy}, {h.placedAt.toISOString().slice(0, 10)}{h.clearedAt && <> · {t('clearedOn', { date: h.clearedAt.toISOString().slice(0, 10), note: h.clearNote ?? '' })}</>}</p>
              {!h.clearedAt && can(a, 'investors.hold') && h.kind !== 'DEATH' && <ClearHoldForm investorId={v.id} holdId={h.id} />}
            </li>))}</ul>
        )}
        {can(a, 'investors.hold') && openHolds.length < 6 && <HoldForm investorId={v.id} />}
        {can(a, 'investors.hold') && v.status === 'ACTIVE' && <InvestorDeathForm investorId={v.id} documents={(await getSetting(getDb(), 'investments.onDeath'))?.documents ?? null} />}
      </section>

      <section className={card}>
        <h2 className="text-base font-semibold">{t('accounts')}</h2>
        {d.accounts.length === 0 ? <p className="text-sm text-muted">{t('noAccounts')}</p> : (
          <ul className="space-y-2 text-sm">{d.accounts.map((x) => (
            <li key={x.id} className="space-y-1 border-t border-line pt-2">
              <p>{x.bankName} •••• {x.last4} · {x.ifsc} · {x.holderName} · {t(`proofKind_${x.proofKind}`)} (<a className={link} href={`/funding/files?investor=${v.id}&kind=account&account=${x.id}`} target="_blank" rel="noreferrer">{t('proofFile')}</a>)
                {' '}<Badge tone={x.retiredAt ? 'neutral' : x.verified ? 'ok' : 'warn'}>{x.retiredAt ? t('retired') : x.verified ? t('verified') : t('unverified')}</Badge></p>
              {x.retireReason && <p className="text-xs text-muted">{x.retireReason}</p>}
              {!x.retiredAt && !x.verified && can(a, 'investors.account.verify') && <VerifyAccountForm investorId={v.id} accountId={x.id} />}
              {!x.retiredAt && can(a, 'investors.manage') && <RetireAccountForm investorId={v.id} accountId={x.id} />}
            </li>))}</ul>
        )}
        {can(a, 'investors.manage') && v.status === 'ACTIVE' && <AddAccountForm investorId={v.id} />}
      </section>

      <section className={card}>
        <h2 className="text-base font-semibold">{t('investmentsTitle')}</h2>
        {d.investments.length === 0 ? <p className="text-sm text-muted">{t('noInvestments')}</p> : (
          <ul className="space-y-1 text-sm">{d.investments.map((i) => (
            <li key={i.id}><Link className={link} href={`/investments/${i.id}`}>{i.ref}</Link> · {formatINR(i.amountPaise)} · {(i.rateBpsPerYear / 100).toFixed(2)} % · {t('months', { n: i.tenureMonths })} · {t(`frequency_${i.frequency}`)} · <Badge tone={i.status === 'CONFIRMED' ? 'ok' : i.status === 'CANCELLED' ? 'neutral' : 'warn'}>{t(`invStatus_${i.status}`)}</Badge>{i.maturityDate && <> · {t('maturesOn', { date: i.maturityDate })}</>}</li>
          ))}</ul>
        )}
      </section>
    </div>
  );
}
