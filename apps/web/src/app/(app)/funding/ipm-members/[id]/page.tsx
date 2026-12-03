// Stage 7 · A: one IPM member — details, KYC and agreement (Compliance verifies; yearly re-check), limits and fee (only
// through an approved change, or a cut by the OH / an MD when the setting allows), bank accounts (two people), stop.
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { getIpmMember, listIpmStatements, type IpmMemberDetail } from '@mmgc/funding';
import { NotFoundError, getSetting } from '@mmgc/platform';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import {
  AddAccountForm, ApplyChangeForm, CutLimitsForm, MemberFilesForm, RaiseChangeForm, RetireAccountForm, StatementAnswerForm, StatementSentForm, StopMemberForm, VerifyAccountForm,
  VerifyKycForm,
} from '../../forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';
const link = 'text-accent underline-offset-2 hover:underline';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser({ permission: 'ipm.view' });
  const { id } = await params;
  const db = getDb();
  let m: IpmMemberDetail;
  try { m = await getIpmMember(db, user.actor, id); } catch (e) { if (e instanceof NotFoundError) notFound(); throw e; }
  const t = await getTranslations('funding');
  const format = await getFormatter();
  const approvals = await getSetting(db, 'ipm.approvals').catch(() => null);
  const fee = m.fee;
  const feeText = !fee ? t('member.feeNotSet') : fee.type === 'NONE' ? t('member.fee.NONE')
    : fee.type === 'MONTHLY_FIXED' ? t('member.feeMonthly', { amount: formatINR(BigInt(fee.amountPaise)) })
    : t(`member.feePct_${fee.type}`, { pct: (fee.rateBps / 100).toString() });
  const tds = fee && fee.type !== 'NONE' && fee.tds ? t('member.tdsLine', { section: fee.tds.section, pct: (fee.tds.rateBps / 100).toString(), above: formatINR(BigInt(fee.tds.thresholdPaise)) }) : null;
  const toApply = m.requests.find((r) => r.status === 'COMPLETED' && !r.applied && m.requests.indexOf(r) === 0);
  const open = m.requests.find((r) => r.status === 'PENDING' || r.status === 'RETURNED');
  const file = (q: string) => `/funding/files?member=${m.id}&${q}`;
  const statements = await listIpmStatements(db, user.actor, m.id);
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={`${m.ref} · ${m.fullName}`} subtitle={t('member.subtitle')} />
      <div className="flex flex-wrap gap-2">
        <Badge tone={m.status === 'ACTIVE' ? 'ok' : m.status === 'STOPPED' ? 'danger' : 'warn'}>{t(`memberStatus.${m.status}`)}</Badge>
        {m.kycVerified ? <Badge tone="ok">{t('members.kycOk', { date: m.reviewDueOn ?? '' })}</Badge> : <Badge tone="warn">{t('members.kycPending')}</Badge>}
      </div>
      {m.status === 'STOPPED' && <p className="text-sm text-danger">{t('member.stoppedLine', { reason: m.stopReason ?? '' })}</p>}

      <section className={card}>
        <h2 className="text-base font-semibold">{t('member.details')}</h2>
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <dt className="text-muted">{t('member.phone')}</dt><dd className="tabular-nums">{m.phone}</dd>
          <dt className="text-muted">{t('member.standIn')}</dt><dd>{m.standInName ? `${m.standInName} · ${m.standInPhone}` : '—'}</dd>
          <dt className="text-muted">{t('member.enteredBy')}</dt><dd>{m.createdByName}</dd>
          {m.customerName && <><dt className="text-muted">{t('member.alsoCustomer')}</dt><dd>{m.customerName}</dd></>}
        </dl>
      </section>

      <section className={card}>
        <h2 className="text-base font-semibold">{t('member.kyc')}</h2>
        {m.kycFileKeys.length === 0 ? <p className="text-sm text-muted">{t('member.noFiles')}</p> : (
          <ul className="flex flex-wrap gap-3 text-sm">
            {m.kycFileKeys.map((_, i) => <li key={i}><a className={link} href={file(`kind=kyc&n=${i + 1}`)} target="_blank" rel="noreferrer">{t('member.kycFile', { n: i + 1 })}</a></li>)}
            {m.agreementFileKey && <li><a className={link} href={file('kind=agreement')} target="_blank" rel="noreferrer">{t('member.agreement')}</a></li>}
          </ul>
        )}
        {m.kycVerified && <p className="text-sm">{t('member.verifiedBy', { name: m.kycVerifiedByName ?? '', date: m.kycVerifiedAt ? format.dateTime(m.kycVerifiedAt, { dateStyle: 'medium' }) : '', due: m.reviewDueOn ?? '' })}</p>}
        {m.can.verifyKyc && m.kycFileKeys.length > 0 && m.agreementFileKey && m.createdBy !== user.actor.staffId && <VerifyKycForm memberId={m.id} />}
        {m.can.manage && m.status !== 'STOPPED' && <details><summary className="cursor-pointer text-sm font-medium">{t('member.replaceFiles')}</summary><div className="pt-3"><MemberFilesForm memberId={m.id} /></div></details>}
      </section>

      <section className={card}>
        <h2 className="text-base font-semibold">{t('member.limits')}</h2>
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <dt className="text-muted">{t('members.cols.total')}</dt><dd className="tabular-nums">{m.outstandingCapPaise === null ? '—' : formatINR(m.outstandingCapPaise)}</dd>
          <dt className="text-muted">{t('members.cols.perInstitution')}</dt><dd className="tabular-nums">{m.perInstitutionCapPaise === null ? '—' : formatINR(m.perInstitutionCapPaise)}</dd>
          <dt className="text-muted">{t('member.feeLabel')}</dt><dd>{feeText}{tds && <span className="block text-xs text-muted">{tds}</span>}</dd>
        </dl>
        {m.requests.length > 0 && (
          <ul className="space-y-1 text-sm">
            {m.requests.map((r) => (
              <li key={r.id}><Link className={link} href={`/approvals?open=${r.id}`}>{r.ref}</Link> · {t(`member.kind.${r.kind === 'ADD' ? 'ADD' : 'CHANGE'}`)} · {t(`requestStatus.${r.status}`)}{r.applied ? ` · ${t('member.appliedTag')}` : ''}</li>
            ))}
          </ul>
        )}
        {m.can.manage && toApply && <div><p className="text-sm font-medium">{t('member.toApply', { ref: toApply.ref })}</p><ApplyChangeForm requestId={toApply.id} /></div>}
        {m.can.manage && !open && !toApply && m.kycVerified && (
          <details open={m.status === 'PROPOSED'}><summary className="cursor-pointer text-sm font-medium">{m.status === 'PROPOSED' ? t('member.raiseAdd') : t('member.raiseChangeTitle')}</summary>
            <div className="pt-3"><RaiseChangeForm memberId={m.id} fee={fee as never}
              limits={m.outstandingCapPaise === null ? null : { outstandingCapPaise: m.outstandingCapPaise.toString(), perInstitutionCapPaise: (m.perInstitutionCapPaise ?? 0n).toString() }} /></div>
          </details>
        )}
        {m.can.manage && !m.kycVerified && <p className="text-sm text-muted">{t('member.kycFirst')}</p>}
        {m.can.stop && m.status === 'ACTIVE' && approvals?.cutLimit === 'IMMEDIATE_BY_OH_OR_MD' && (
          <details><summary className="cursor-pointer text-sm font-medium">{t('member.cutTitle')}</summary><div className="pt-3"><CutLimitsForm memberId={m.id} /></div></details>
        )}
      </section>

      <section className={card}>
        <h2 className="text-base font-semibold">{t('member.accounts')}</h2>
        {m.accounts.length === 0 ? <p className="text-sm text-muted">{t('member.noAccounts')}</p> : (
          <ul className="space-y-3 text-sm">
            {m.accounts.map((a) => (
              <li key={a.id} className="space-y-2">
                <p>{a.holderName} · {a.bankName} {a.masked} · {a.ifsc} · <a className={link} href={file(`kind=account&account=${a.id}`)} target="_blank" rel="noreferrer">{t('member.proof')}</a>{' '}
                  <Badge tone={a.retired ? 'neutral' : a.verified ? 'ok' : 'warn'}>{a.retired ? t('member.retired') : a.verified ? t('member.verified') : t('member.unverified')}</Badge></p>
                {!a.retired && !a.verified && m.can.verifyAccount && a.addedBy !== user.actor.staffId && <VerifyAccountForm memberId={m.id} accountId={a.id} />}
                {!a.retired && m.can.manage && <details><summary className="cursor-pointer text-xs">{t('member.retireTitle')}</summary><div className="pt-2"><RetireAccountForm memberId={m.id} accountId={a.id} /></div></details>}
              </li>
            ))}
          </ul>
        )}
        {m.can.manage && m.status !== 'STOPPED' && <details><summary className="cursor-pointer text-sm font-medium">{t('member.addAccountTitle')}</summary><div className="pt-3"><AddAccountForm memberId={m.id} holder={m.fullName} /></div></details>}
      </section>

      <section id="statements" className={card}>
        <h2 className="text-base font-semibold">{t('statement.title')}</h2>
        <p className="text-xs text-muted">{t('statement.hint')}</p>
        {statements.length === 0 ? <p className="text-sm text-muted">{t('statement.none')}</p> : (
          <ul className="space-y-3 text-sm">
            {statements.map((st) => (
              <li key={st.id} className="space-y-2 border-t border-line pt-2">
                <p>
                  <Link className={link} href={`/funding/ipm-members/${m.id}/statements/${st.id}`}>{t('statement.period', { from: st.periodFrom, to: st.periodTo })}</Link>
                  {' · '}{t('statement.pledges', { n: st.lines.length })} · {formatINR(st.totalPaise)}{' '}
                  <Badge tone={st.status === 'CONFIRMED' ? 'ok' : st.status === 'DISPUTED' ? 'danger' : 'warn'}>{t(`statement.status_${st.status}`)}</Badge>
                </p>
                {st.signedFileKey && <p><a className={link} href={file(`kind=statement&statement=${st.id}`)} target="_blank" rel="noreferrer">{t('statement.viewSigned')}</a></p>}
                {st.note && <p className="text-muted">{st.note}</p>}
                {st.status === 'TO_SEND' && m.can.manage && <StatementSentForm memberId={m.id} statementId={st.id} />}
                {st.status === 'SENT' && m.can.manage && <StatementAnswerForm memberId={m.id} statementId={st.id} />}
              </li>
            ))}
          </ul>
        )}
      </section>

      {m.can.stop && m.status !== 'STOPPED' && (
        <section className={card}>
          <h2 className="text-base font-semibold">{t('member.stopTitle')}</h2>
          <p className="text-sm text-muted">{t('member.stopHint')}</p>
          <StopMemberForm memberId={m.id} />
        </section>
      )}
    </div>
  );
}
