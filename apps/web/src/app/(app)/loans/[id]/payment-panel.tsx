// Owner: 3b track A. "Take payment" panel (quote, split + explain, mode / UTR / proof, excess choice, receipt).
// Contract slot (mounted by the loan page — the page file is the controller's): replace the body, keep the export and props.
//
// Also on this panel (track A): an imported loan waiting for its scheme (product owner 2 Dec: nothing is processed until
// an MD assigns it — an "Assign scheme" link for MDs), approved back-dated payments to post, a back-dated payment request,
// and an imported loan's opening-balance corrections.
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { approvedBackdates, openingCorrectionsOf, usableWaivers } from '@mmgc/lending';
import { payoutSourceAccounts } from '@mmgc/ledger';
import { formatINR } from '@mmgc/domain';
import { can, type Actor } from '@mmgc/platform';
import type { LoanPageData } from '@mmgc/lending';
import { Alert, Badge, Field, Input, Money, Select, Textarea, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { ActionForm } from '../../payments/_components/action-form';
import { PaymentForm, ProofField } from '../../payments/_components/payment-form';
import { WithdrawApprovalForm } from '../../approvals/withdraw-approval-form';
import {
  applyOpeningCorrectionAction, postBackdatedAction, requestBackdateAction, requestOpeningCorrectionAction,
} from '../../payments/actions';

const LINK = 'inline-flex min-h-11 items-center font-medium text-accent underline underline-offset-2';

export async function PaymentPanel({ actor, page }: { actor: Actor; page: LoanPageData }) {
  if (page.loan.status === 'CLOSED') return null;
  const t = await getTranslations('payments');
  const ti = await getTranslations('importedLoans');
  const format = await getFormatter();
  const db = getDb();
  const loan = page.loan;
  const branch = { branchId: loan.branchId };
  const mayPost = can(actor, 'payments.post', branch);
  const mayCorrect = can(actor, 'openingCorrection.request', branch);
  const date = (d: string) => format.dateTime(new Date(`${d}T00:00:00+05:30`), { dateStyle: 'medium' });

  // Product owner (2 Dec): an imported loan waits for its scheme; nothing is processed on it until an MD assigns one.
  if (loan.source === 'IMPORT' && !loan.scheme) {
    return (
      <section id="payment" aria-label={t('panel.title')} className="scroll-mt-20 space-y-3 rounded-xl border border-line bg-surface p-4">
        <h2 className="font-semibold">{t('panel.title')}</h2>
        <Alert tone="warn">{t('panel.waitingForScheme')}</Alert>
        {can(actor, 'importedLoans.assignScheme', branch)
          ? <Link href={`/admin/imported-loans?loan=${loan.id}`} className={buttonClass('primary')}>{ti('assignScheme')}</Link>
          : <p className="text-sm text-muted">{t('panel.askMd')}</p>}
      </section>
    );
  }
  if (!mayPost && !mayCorrect) return null;

  const banks = mayPost
    ? (await payoutSourceAccounts(db, loan.branchId)).filter((a) => a.kind === 'BANK')
      .map((a) => ({ id: a.id, label: `${a.name}${a.bankName ? ` · ${a.bankName}` : ''}${a.last4 ? ` ·· ${a.last4}` : ''}` }))
    : [];
  const backdates = mayPost ? await approvedBackdates(db, actor, loan.id) : [];
  // Stage 6 · F: approved waivers the counter may use with this payment.
  const waivers = mayPost && loan.type === 'GOLD'
    ? (await usableWaivers(db, actor, loan.id)).map((w) => ({
      requestId: w.requestId,
      label: t('form.waiverOption', { ref: w.ref, amount: formatINR(w.interestPaise + w.penalPaise), until: date(w.validUntil) }),
    }))
    : [];
  const corrections = loan.source === 'IMPORT' && mayCorrect ? await openingCorrectionsOf(db, actor, loan.id) : [];
  const mayBackdate = can(actor, 'payments.backdate.request', branch);

  return (
    <section id="payment" aria-label={t('panel.title')} className="scroll-mt-20 space-y-4 rounded-xl border border-line bg-surface p-4">
      <h2 className="font-semibold">{t('panel.title')}</h2>
      {mayPost && <PaymentForm loanId={loan.id} banks={banks} closeHref={`/loans/${loan.id}/close`} waivers={waivers} />}

      {backdates.length > 0 && (
        <div className="space-y-2">
          <h3 className="font-semibold">{t('backdate.approvedTitle')}</h3>
          <ul className="space-y-3">
            {backdates.map((b) => (
              <li key={b.requestId} className="space-y-2 rounded-lg border border-line p-3">
                <p className="text-sm">
                  {t('backdate.approvedLine', { ref: b.ref, date: date(b.data.businessDate), mode: t(`modes.${b.data.mode}`) })}{' '}
                  <Money paise={b.data.amountPaise} />
                </p>
                <ActionForm action={postBackdatedAction} submitLabel={t('backdate.post')} confirm={{ confirmLabel: t('backdate.postConfirm') }} variant="primary"
                  hidden={{
                    loanId: loan.id, requestId: b.requestId, businessDate: b.data.businessDate, amountPaise: b.data.amountPaise, mode: b.data.mode,
                    reference: b.data.reference ?? '', excessChoice: b.data.excessChoice ?? '',
                    expectedSplit: JSON.stringify({ ...b.data.quotedSplit, excessPaise: b.data.excessPaise }),
                  }}>
                  {b.data.mode !== 'CASH' && banks.length > 1 && (
                    <Field label={t('form.bankAccount')} htmlFor={`bd-bank-${b.requestId}`}>
                      <Select id={`bd-bank-${b.requestId}`} name="receivingAccountId" required defaultValue="">
                        <option value="" disabled>{t('form.chooseBank')}</option>
                        {banks.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                      </Select>
                    </Field>
                  )}
                </ActionForm>
                <WithdrawApprovalForm requestId={b.requestId} refText={b.ref} back={`/loans/${loan.id}`} />
              </li>
            ))}
          </ul>
        </div>
      )}

      {mayBackdate && (
        <details className="rounded-lg border border-line p-3">
          <summary className="min-h-11 cursor-pointer py-2 font-medium">{t('backdate.title')}</summary>
          <p className="mb-3 text-sm text-muted">{t('backdate.desc')}</p>
          <ActionForm action={requestBackdateAction} submitLabel={t('backdate.submit')} variant="secondary" hidden={{ loanId: loan.id }}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t('backdate.date')} htmlFor="bd-date"><Input id="bd-date" name="businessDate" type="date" required /></Field>
              <Field label={t('form.amount')} htmlFor="bd-amount" hint={t('form.amountHint')}><Input id="bd-amount" name="amount" inputMode="decimal" required /></Field>
              <Field label={t('form.mode')} htmlFor="bd-mode">
                <Select id="bd-mode" name="mode" required defaultValue="">
                  <option value="" disabled>{t('form.chooseMode')}</option>
                  {(['CASH', 'UPI', 'BANK'] as const).map((m) => <option key={m} value={m}>{t(`modes.${m}`)}</option>)}
                </Select>
              </Field>
              <Field label={t('form.referenceOptional')} htmlFor="bd-ref" hint={t('form.referenceHint')}><Input id="bd-ref" name="reference" autoComplete="off" /></Field>
            </div>
            {/* Final review m-A3: the proof of a UPI / bank payment travels with the request to the posted payment. */}
            <ProofField loanId={loan.id} inputId="bd-proof" />
            <Field label={t('backdate.reason')} htmlFor="bd-reason"><Textarea id="bd-reason" name="reason" required /></Field>
          </ActionForm>
        </details>
      )}

      {loan.source === 'IMPORT' && mayCorrect && (
        <details className="rounded-lg border border-line p-3">
          <summary className="min-h-11 cursor-pointer py-2 font-medium">{ti('correction.title')}</summary>
          <p className="mb-3 text-sm text-muted">{ti('correction.desc')}</p>
          {corrections.length > 0 && (
            <ul className="mb-3 space-y-2">
              {corrections.map((c) => (
                <li key={c.requestId} className="space-y-2 rounded-lg border border-line p-3 text-sm">
                  <p className="flex flex-wrap items-center gap-2">
                    <Badge tone={c.status === 'COMPLETED' ? 'ok' : 'warn'}>{ti(`correction.status.${c.status}`)}</Badge>
                    {ti('correction.line', { ref: c.ref, direction: ti(`correction.direction.${c.data.direction}`) })}
                    <span>{ti('correction.principal')} <Money paise={c.data.principalPaise} /></span>
                    <span>{ti('correction.interest')} <Money paise={c.data.interestPaise} /></span>
                  </p>
                  {c.status === 'COMPLETED' && (
                    <>
                      <ActionForm action={applyOpeningCorrectionAction} submitLabel={ti('correction.apply')} confirm={{ confirmLabel: ti('correction.applyConfirm') }}
                        hidden={{ requestId: c.requestId, loanId: loan.id }} />
                      <WithdrawApprovalForm requestId={c.requestId} refText={c.ref} back={`/loans/${loan.id}`} />
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
          <ActionForm action={requestOpeningCorrectionAction} submitLabel={ti('correction.submit')} variant="secondary" hidden={{ loanId: loan.id }}>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">{ti('correction.directionLegend')}</legend>
              {(['UP', 'DOWN'] as const).map((d) => (
                <label key={d} className="flex min-h-11 items-center gap-2 text-sm">
                  <input type="radio" name="direction" value={d} /> {ti(`correction.direction.${d}`)}
                </label>
              ))}
            </fieldset>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={ti('correction.principal')} htmlFor="oc-principal" hint={ti('correction.amountHint')}><Input id="oc-principal" name="principal" inputMode="decimal" /></Field>
              <Field label={ti('correction.interest')} htmlFor="oc-interest" hint={ti('correction.amountHint')}><Input id="oc-interest" name="interest" inputMode="decimal" /></Field>
            </div>
            <Field label={ti('correction.reason')} htmlFor="oc-reason"><Textarea id="oc-reason" name="reason" required /></Field>
          </ActionForm>
        </details>
      )}
      {/* Final review P-M5: today's receipts are for payments.post holders (an MD here only to correct gets no dead link). */}
      {mayPost && <p className="text-sm"><Link href="/payments" className={LINK}>{t('panel.todayLink')}</Link></p>}
    </section>
  );
}
