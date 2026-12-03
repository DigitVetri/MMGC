'use client';
// Owner: Stage 6 track B. Pick customers, pick a collector (or the pool), move them — all of a customer's loans together.
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Field, Input, Select } from '@mmgc/ui';
import { Result } from '@/components/takeover-forms';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { assignCustomersAction } from '../actions';

export interface AssignRow { customerId: string; name: string; cid: string; liveLoans: number; collectorName: string | null }

export function AssignForm({ rows, collectors }: { rows: AssignRow[]; collectors: { id: string; name: string }[] }) {
  const t = useTranslations('collection.assign');
  const { state, pending, clientError, onSubmit } = useFormAction(assignCustomersAction, IDLE as ActionState);
  const [q, setQ] = useState('');
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? rows.filter((r) => r.name.toLowerCase().includes(s) || r.cid.toLowerCase().includes(s)) : rows;
  }, [q, rows]);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('to')} htmlFor="as-to">
          <Select id="as-to" name="collectorStaffId" defaultValue="" required>
            <option value="" disabled>{t('choose')}</option>
            <option value="POOL">{t('pool')}</option>
            {collectors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label={t('reason')} htmlFor="as-reason"><Input id="as-reason" name="reason" maxLength={300} /></Field>
        <Field label={t('search')} htmlFor="as-q"><Input id="as-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" /></Field>
      </div>
      <fieldset>
        <legend className="mb-2 text-sm font-medium">{t('customers', { count: rows.length })}</legend>
        {rows.length === 0 ? <p className="text-sm text-muted">{t('empty')}</p> : (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {rows.map((r) => (
              <li key={r.customerId} hidden={!shown.includes(r)}>
                <label className="flex min-h-11 items-center gap-3 px-3 py-2 text-sm">
                  <input type="checkbox" name="customerIds" value={r.customerId} className="size-5" />
                  <span className="min-w-0 flex-1"><span className="font-medium">{r.name}</span> <span className="text-muted">{r.cid}</span></span>
                  <span className="text-muted">{t('loans', { count: r.liveLoans })}</span>
                  <span className="w-40 truncate text-right">{r.collectorName ?? t('pool')}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </fieldset>
      <Result state={state} clientError={clientError} />
      <Button type="submit" disabled={pending}>{t('submit')}</Button>
    </form>
  );
}
