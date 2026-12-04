// Stage 8 · D: /accounts/expenses — submit an expense with its bill; approve at its level; pay; vendors and heads.
import { getTranslations } from 'next-intl/server';
import { formatINR, todayIST } from '@mmgc/domain';
import { listExpenseHeads, listExpenses, listVendors, moneyAccounts } from '@mmgc/ledger';
import { can, listBranches } from '@mmgc/platform';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { AddHeadForm, AddVendorForm, DecideExpenseForm, PayExpenseForm, SubmitExpenseForm, VerifyVendorForm } from './forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';
const TONE = { SUBMITTED: 'warn', APPROVED: 'navy', PAID: 'ok', REJECTED: 'danger' } as const;

export default async function ExpensesPage() {
  const user = await requireUser({ permission: 'expenses.view' });
  const t = await getTranslations('expenses');
  const db = getDb();
  const [rows, heads, vendors, branches, money] = await Promise.all([
    listExpenses(db, user.actor), listExpenseHeads(db), listVendors(db, user.actor), listBranches(db, { activeOnly: true }), moneyAccounts(db),
  ]);
  const me = user.actor.staffId;
  const waiting = rows.filter((r) => r.status === 'SUBMITTED');
  const toPay = rows.filter((r) => r.status === 'APPROVED');
  const line = (r: (typeof rows)[number]) => (
    <span>
      <a className="underline" href={`/accounts/files?expense=${r.id}`} target="_blank" rel="noreferrer">{r.head}</a> · {r.description}{r.vendor && <> · {r.vendor}</>}{r.bill_no && <> · {t('billShort', { no: r.bill_no })}</>} · {r.branch} · {r.bill_date}
      {' '}<span className="font-semibold tabular-nums">{formatINR(BigInt(r.amount))}</span>
    </span>
  );
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {can(user.actor, 'expenses.submit') && (
        <section className={card}><h2 className="text-base font-semibold">{t('newExpense')}</h2>
          {heads.length === 0 ? <p className="text-sm text-muted">{t('noHeads')}</p>
            : <SubmitExpenseForm heads={heads} branches={branches.map((b) => ({ id: b.id, name: b.name }))} vendors={vendors.filter((v) => v.verifier).map((v) => ({ id: v.id, name: v.name }))} today={todayIST()} />}
        </section>
      )}
      <section className={card}>
        <h2 className="text-base font-semibold">{t('waiting', { n: waiting.length })}</h2>
        <ul className="divide-y divide-line text-sm">
          {waiting.map((r) => (
            <li key={r.id} className="space-y-2 py-2">
              <p>{line(r)}</p>
              <p className="text-xs text-muted">{t('submittedBy', { name: r.submitter, level: t(`level.${r.approver_level}`) })}</p>
              {can(user.actor, 'expenses.approve') && r.submitted_by !== me && <DecideExpenseForm expenseId={r.id} />}
            </li>
          ))}
        </ul>
      </section>
      <section className={card}>
        <h2 className="text-base font-semibold">{t('toPay', { n: toPay.length })}</h2>
        <ul className="divide-y divide-line text-sm">
          {toPay.map((r) => (
            <li key={r.id} className="space-y-2 py-2">
              <p>{line(r)}</p>
              <p className="text-xs text-muted">{t('approvedBy', { name: r.approver ?? '' })}</p>
              {can(user.actor, 'expenses.pay') && r.submitted_by !== me && (
                <PayExpenseForm expenseId={r.id} accounts={money.filter((a) => a.kind !== 'CASH' || a.branch_id === r.branch_id).map((a) => ({ id: a.id, name: a.name }))} />
              )}
            </li>
          ))}
        </ul>
      </section>
      <section className={card}>
        <h2 className="text-base font-semibold">{t('recent')}</h2>
        <ul className="divide-y divide-line text-sm">
          {rows.filter((r) => r.status === 'PAID' || r.status === 'REJECTED').slice(0, 50).map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">{line(r)}<Badge tone={TONE[r.status as keyof typeof TONE]}>{t(`status.${r.status}`)}</Badge></li>
          ))}
        </ul>
      </section>
      <section className={card}>
        <h2 className="text-base font-semibold">{t('vendors')}</h2>
        {can(user.actor, 'vendors.manage') && <AddVendorForm />}
        <ul className="divide-y divide-line text-sm">
          {vendors.map((v) => (
            <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>{v.name}{v.gstin && <> · GSTIN {v.gstin}</>}{v.pan && <> · PAN {v.pan}</>}</span>
              {v.verifier ? <Badge tone="ok">{t('verifiedBy', { name: v.verifier })}</Badge>
                : can(user.actor, 'vendors.manage') && v.added_by !== me ? <VerifyVendorForm vendorId={v.id} /> : <Badge tone="warn">{t('toVerify')}</Badge>}
            </li>
          ))}
        </ul>
      </section>
      <section className={card}>
        <h2 className="text-base font-semibold">{t('heads')}</h2>
        <p className="text-sm">{heads.map((h) => h.name).join(' · ') || t('noHeads')}</p>
        {can(user.actor, 'expenses.heads') && <AddHeadForm />}
      </section>
    </div>
  );
}
