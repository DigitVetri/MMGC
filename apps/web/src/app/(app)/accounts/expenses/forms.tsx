'use client';
// Stage 8 · D: expense, vendor, head and journal forms. Bills and documents upload first (/accounts/files) and the form
// carries the stored file's key.
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Field, Input, Select, Textarea } from '@mmgc/ui';
import { IDEMPOTENCY_FIELD, newIdempotencyKey } from '@/lib/idempotency';
import { ActionForm } from '../../funding/forms';
import {
  addHeadAction, addVendorAction, approveExpenseAction, approveJournalAction, payExpenseAction, prepareJournalAction, rejectExpenseAction, rejectJournalAction,
  submitExpenseAction, verifyVendorAction,
} from './actions';

type Opt = { id: string; name: string };

function FileKey({ kind, name, label, id }: { kind: 'expense' | 'journal'; name: string; label: string; id: string }) {
  const t = useTranslations('expenses.files');
  const [s, setS] = useState<{ k: 'idle' | 'busy' } | { k: 'ok'; key: string } | { k: 'err'; m: string }>({ k: 'idle' });
  const onChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setS({ k: 'busy' });
    const body = new FormData();
    body.set('file', file, file.name);
    body.set(IDEMPOTENCY_FIELD, newIdempotencyKey());
    try {
      const res = await fetch(`/accounts/files?for=${kind}`, { method: 'POST', body, credentials: 'same-origin' });
      const j = (await res.json().catch(() => null)) as { ok?: boolean; fileKey?: string; message?: string } | null;
      setS(res.ok && j?.ok && j.fileKey ? { k: 'ok', key: j.fileKey } : { k: 'err', m: j?.message ?? t('failed') });
    } catch {
      setS({ k: 'err', m: t('failed') });
    }
  };
  return (
    <div className="space-y-1">
      <Field label={label} htmlFor={id} error={s.k === 'err' ? s.m : undefined}>
        <input id={id} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={onChange} disabled={s.k === 'busy'} className="block min-h-11 text-sm" />
      </Field>
      {s.k === 'busy' && <p className="text-xs text-muted" role="status">{t('uploading')}</p>}
      {s.k === 'ok' && <p className="text-xs text-ok" role="status">{t('saved')}</p>}
      <input type="hidden" name={name} value={s.k === 'ok' ? s.key : ''} />
    </div>
  );
}

export function SubmitExpenseForm({ heads, branches, vendors, today }: { heads: Opt[]; branches: Opt[]; vendors: Opt[]; today: string }) {
  const t = useTranslations('expenses');
  return (
    <ActionForm action={submitExpenseAction} hidden={{}} submit={t('submit')} keepOpen>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('head')} htmlFor="ex-h"><Select id="ex-h" name="headAccountId" required defaultValue=""><option value="" disabled>{t('choose')}</option>{heads.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</Select></Field>
        <Field label={t('branch')} htmlFor="ex-b"><Select id="ex-b" name="branchId" required defaultValue={branches[0]?.id ?? ''}>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
        <Field label={t('vendor')} htmlFor="ex-v"><Select id="ex-v" name="vendorId" defaultValue=""><option value="">{t('noVendor')}</option>{vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</Select></Field>
        <Field label={t('billNo')} htmlFor="ex-n"><Input id="ex-n" name="billNo" maxLength={60} /></Field>
        <Field label={t('billDate')} htmlFor="ex-d"><Input id="ex-d" name="billDate" type="date" required defaultValue={today} max={today} /></Field>
        <Field label={t('amount')} htmlFor="ex-a"><Input id="ex-a" name="amount" inputMode="decimal" required /></Field>
      </div>
      <Field label={t('description')} htmlFor="ex-ds"><Input id="ex-ds" name="description" minLength={3} maxLength={500} required /></Field>
      <FileKey kind="expense" name="billFileKey" label={t('bill')} id="ex-f" />
    </ActionForm>
  );
}

export function DecideExpenseForm({ expenseId }: { expenseId: string }) {
  const t = useTranslations('expenses');
  return (
    <div className="flex flex-wrap gap-2">
      <ActionForm action={approveExpenseAction} hidden={{ expenseId }} submit={t('approve')} />
      <details><summary className="cursor-pointer text-sm">{t('reject')}</summary>
        <ActionForm action={rejectExpenseAction} hidden={{ expenseId }} submit={t('reject')} variant="danger">
          <Field label={t('reason')} htmlFor={`rj-${expenseId}`}><Textarea id={`rj-${expenseId}`} name="reason" rows={2} minLength={3} required /></Field>
        </ActionForm>
      </details>
    </div>
  );
}

export function PayExpenseForm({ expenseId, accounts }: { expenseId: string; accounts: Opt[] }) {
  const t = useTranslations('expenses');
  return (
    <details><summary className="cursor-pointer text-sm font-medium">{t('pay')}</summary>
      <ActionForm action={payExpenseAction} hidden={{ expenseId }} submit={t('pay')}>
        <Field label={t('payFrom')} htmlFor={`pf-${expenseId}`}><Select id={`pf-${expenseId}`} name="fromAccountId" required defaultValue=""><option value="" disabled>{t('choose')}</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
        <Field label={t('paymentRef')} htmlFor={`pr-${expenseId}`} hint={t('paymentRefHint')}><Input id={`pr-${expenseId}`} name="paymentRef" maxLength={60} /></Field>
      </ActionForm>
    </details>
  );
}

export function AddVendorForm() {
  const t = useTranslations('expenses');
  return (
    <details><summary className="cursor-pointer text-sm font-medium">{t('addVendor')}</summary>
      <ActionForm action={addVendorAction} hidden={{}} submit={t('addVendor')}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('vendorName')} htmlFor="av-n"><Input id="av-n" name="name" required minLength={2} /></Field>
          <Field label={t('phone')} htmlFor="av-p"><Input id="av-p" name="phone" inputMode="numeric" /></Field>
          <Field label="PAN" htmlFor="av-pan"><Input id="av-pan" name="pan" /></Field>
          <Field label="GSTIN" htmlFor="av-g"><Input id="av-g" name="gstin" /></Field>
          <Field label={t('tdsSection')} htmlFor="av-t" hint={t('tdsSectionHint')}><Input id="av-t" name="tdsSection" maxLength={12} /></Field>
        </div>
      </ActionForm>
    </details>
  );
}

export function VerifyVendorForm({ vendorId }: { vendorId: string }) {
  const t = useTranslations('expenses');
  return <ActionForm action={verifyVendorAction} hidden={{ vendorId }} submit={t('verify')} variant="secondary" />;
}

export function AddHeadForm() {
  const t = useTranslations('expenses');
  return (
    <details><summary className="cursor-pointer text-sm font-medium">{t('addHead')}</summary>
      <ActionForm action={addHeadAction} hidden={{}} submit={t('addHead')}>
        <Field label={t('headName')} htmlFor="ah-n"><Input id="ah-n" name="name" required minLength={2} maxLength={80} /></Field>
      </ActionForm>
    </details>
  );
}

export function PrepareJournalForm({ accounts, branches, today }: { accounts: Opt[]; branches: Opt[]; today: string }) {
  const t = useTranslations('expenses.journals');
  return (
    <ActionForm action={prepareJournalAction} hidden={{}} submit={t('prepare')} keepOpen>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('kind')} htmlFor="pj-k"><Select id="pj-k" name="kind" required defaultValue="TRANSFER">{(['TRANSFER', 'ADJUSTMENT', 'JOURNAL'] as const).map((k) => <option key={k} value={k}>{t(`kinds.${k}`)}</option>)}</Select></Field>
        <Field label={t('date')} htmlFor="pj-d"><Input id="pj-d" name="businessDate" type="date" required defaultValue={today} max={today} /></Field>
        <Field label={t('branch')} htmlFor="pj-b"><Select id="pj-b" name="branchId" required defaultValue={branches[0]?.id ?? ''}>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
      </div>
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="grid gap-2 sm:grid-cols-[2fr_1fr_1fr]">
          <Field label={t('account', { n: i + 1 })} htmlFor={`pj-a${i}`}><Select id={`pj-a${i}`} name={`acc${i}`} required={i < 2} defaultValue=""><option value="">{t('none')}</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
          <Field label={t('side')} htmlFor={`pj-s${i}`}><Select id={`pj-s${i}`} name={`side${i}`} defaultValue={i % 2 === 0 ? 'DR' : 'CR'}><option value="DR">{t('dr')}</option><option value="CR">{t('cr')}</option></Select></Field>
          <Field label={t('amount')} htmlFor={`pj-m${i}`}><Input id={`pj-m${i}`} name={`amt${i}`} inputMode="decimal" required={i < 2} /></Field>
        </div>
      ))}
      <Field label={t('reason')} htmlFor="pj-r"><Textarea id="pj-r" name="reason" rows={2} minLength={3} required /></Field>
      <FileKey kind="journal" name="documentKey" label={t('document')} id="pj-f" />
    </ActionForm>
  );
}

export function DecideJournalForm({ journalId, label }: { journalId: string; label: string }) {
  const t = useTranslations('expenses.journals');
  return (
    <div className="flex flex-wrap gap-2">
      <ActionForm action={approveJournalAction} hidden={{ journalId }} submit={label} />
      <details><summary className="cursor-pointer text-sm">{t('reject')}</summary>
        <ActionForm action={rejectJournalAction} hidden={{ journalId }} submit={t('reject')} variant="danger">
          <Field label={t('reason')} htmlFor={`jr-${journalId}`}><Textarea id={`jr-${journalId}`} name="reason" rows={2} minLength={3} required /></Field>
        </ActionForm>
      </details>
    </div>
  );
}
