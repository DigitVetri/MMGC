'use client';
// Owner: T3. Editor for the 'documents.checklists' setting (request types and their items). Saves through the
// settings action (settings.manage, idempotent, versioned, audited).
import { useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { CUSTOMER_UPLOAD_DOCUMENT_TYPES, type DocumentType } from '@mmgc/domain';
import { Alert, Button, Card, Field, Input, Select } from '@mmgc/ui';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { saveChecklistsAction } from './actions';

export interface ChecklistTemplate {
  requestType: string;
  label: string;
  items: { code: string; label: string; documentType: DocumentType | null; required: boolean }[];
}
export interface ChecklistSettingMeta { version: number; updatedBy: string | null; updatedAt: string | null }

type Row = ChecklistTemplate['items'][number] & { key: number };
type Tpl = Omit<ChecklistTemplate, 'items'> & { key: number; items: Row[] };

let nextKey = 1;
const k = () => nextKey++;

export function ChecklistSettingsForm({ value, meta }: { value: ChecklistTemplate[]; meta: ChecklistSettingMeta }) {
  const t = useTranslations('documents.checklistSettings');
  const td = useTranslations('documents.types');
  const ts = useTranslations('settings');
  const tc = useTranslations('common');
  const format = useFormatter();
  const init = () => value.map((c) => ({ ...c, key: k(), items: c.items.map((i) => ({ ...i, key: k() })) }));
  const [tpls, setTpls] = useState<Tpl[]>(init);
  // After a save the page brings the new version: show exactly what was saved (adjust state during render).
  const [shownVersion, setShownVersion] = useState(meta.version);
  if (shownVersion !== meta.version) {
    setShownVersion(meta.version);
    setTpls(init());
  }
  const { state, pending, onSubmit } = useFormAction(saveChecklistsAction, IDLE as ActionState, {
    prepare: (fd) => {
      fd.set('value', JSON.stringify(tpls.map(({ key: _k, items, ...c }) => ({
        ...c, requestType: c.requestType.trim().toUpperCase(), items: items.map(({ key: _i, ...i }) => ({ ...i, code: i.code.trim().toUpperCase() })),
      }))));
    },
  });
  const setTpl = (key: number, patch: Partial<Tpl>) => setTpls(tpls.map((c) => (c.key === key ? { ...c, ...patch } : c)));
  const setItem = (tk: number, ik: number, patch: Partial<Row>) =>
    setTpls(tpls.map((c) => (c.key === tk ? { ...c, items: c.items.map((i) => (i.key === ik ? { ...i, ...patch } : i)) } : c)));
  const errors = state.status === 'error' ? [state.message, ...Object.values(state.fieldErrors ?? {})].filter((m, i, a) => a.indexOf(m) === i).join(' ') : null;
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-6">
      <input type="hidden" name="expectedVersion" value={meta.version} />
      {tpls.map((c) => (
        <Card key={c.key} className="space-y-4 p-4">
          <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <Field label={t('requestType')} htmlFor={`rt-${c.key}`} hint={t('requestTypeHint')}>
              <Input id={`rt-${c.key}`} value={c.requestType} onChange={(e) => setTpl(c.key, { requestType: e.target.value })} autoCapitalize="characters" />
            </Field>
            <Field label={t('label')} htmlFor={`rl-${c.key}`}>
              <Input id={`rl-${c.key}`} value={c.label} onChange={(e) => setTpl(c.key, { label: e.target.value })} />
            </Field>
            <Button variant="ghost" onClick={() => setTpls(tpls.filter((x) => x.key !== c.key))}>
              {t('removeChecklist', { label: c.label || c.requestType })}
            </Button>
          </div>
          <fieldset className="space-y-3">
            <legend className="text-sm font-medium text-ink">{t('items')}</legend>
            {c.items.map((i) => (
              <div key={i.key} className="grid grid-cols-1 gap-3 rounded-lg border border-line p-3 sm:grid-cols-[8rem_1fr_12rem] lg:grid-cols-[8rem_1fr_12rem_auto_auto] lg:items-end">
                <Field label={t('itemCode')} htmlFor={`ic-${i.key}`}>
                  <Input id={`ic-${i.key}`} value={i.code} onChange={(e) => setItem(c.key, i.key, { code: e.target.value })} />
                </Field>
                <Field label={t('itemLabel')} htmlFor={`il-${i.key}`}>
                  <Input id={`il-${i.key}`} value={i.label} onChange={(e) => setItem(c.key, i.key, { label: e.target.value })} />
                </Field>
                <Field label={t('documentType')} htmlFor={`id-${i.key}`}>
                  <Select id={`id-${i.key}`} value={i.documentType ?? ''} onChange={(e) => setItem(c.key, i.key, { documentType: (e.target.value || null) as DocumentType | null })}>
                    <option value="">{t('paperOnly')}</option>
                    {CUSTOMER_UPLOAD_DOCUMENT_TYPES.map((d) => <option key={d} value={d}>{td(d)}</option>)}
                  </Select>
                </Field>
                <label className="inline-flex min-h-11 items-center gap-2 text-sm sm:min-h-10">
                  <input type="checkbox" checked={i.required} onChange={(e) => setItem(c.key, i.key, { required: e.target.checked })} className="size-4 accent-[var(--color-navy)]" />
                  {t('required')}
                </label>
                <Button variant="ghost" onClick={() => setTpl(c.key, { items: c.items.filter((x) => x.key !== i.key) })}>
                  {t('removeItem', { label: i.label || i.code })}
                </Button>
              </div>
            ))}
            <Button variant="secondary" onClick={() => setTpl(c.key, { items: [...c.items, { code: '', label: '', documentType: null, required: false, key: k() }] })}>
              {t('addItem')}
            </Button>
          </fieldset>
        </Card>
      ))}
      <Button variant="secondary" onClick={() => setTpls([...tpls, { requestType: '', label: '', key: k(), items: [{ code: '', label: '', documentType: null, required: true, key: k() }] }])}>
        {t('addChecklist')}
      </Button>
      <Field label={ts('reason')} htmlFor="checklists-reason">
        <Input id="checklists-reason" name="reason" placeholder={ts('reasonHint')} />
      </Field>
      {errors && <Alert tone="danger">{errors}</Alert>}
      {state.status === 'ok' && <Alert tone="ok">{state.message}</Alert>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted">
          {meta.version && meta.updatedAt
            ? ts('lastChanged', { version: meta.version, name: meta.updatedBy ?? '—', date: format.dateTime(new Date(meta.updatedAt), { dateStyle: 'medium', timeStyle: 'short' }) })
            : ts('usingDefault')}
        </p>
        <Button type="submit" disabled={pending} aria-busy={pending}>{pending ? tc('saving') : tc('save')}</Button>
      </div>
    </form>
  );
}
