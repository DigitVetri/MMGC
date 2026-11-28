'use client';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  APPRAISER_OF_RECORD, RAISER, ROLES, SLA_STEP_KEYS, STEP_KINDS, STEP_PERMISSIONS, type ChainDefinition, type Role, type SlaStepKey,
  type StepKind, type StepPermission,
} from '@mmgc/domain';
import { Alert, Button, Field, Input, Select, Textarea } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { addChainVersionAction } from './actions';

type When = 'always' | 'LTE' | 'GT';
interface Row {
  key: number;
  code: string;
  kind: StepKind;
  permission: StepPermission;
  assigneeRole: Role;
  slaKey: SlaStepKey;
  when: When;
  /** differentFrom APPRAISER_OF_RECORD. RAISER is always included. */
  appraiser: boolean;
  /** Earlier steps (by row key) whose decider must differ. */
  refs: number[];
}

/** 'requests.approve.oh' → message key 'approveOh' (dots are message paths). */
export const permissionKey = (p: StepPermission) =>
  ({ 'requests.check': 'check', 'requests.approve.oh': 'approveOh', 'requests.approve.md': 'approveMd', 'payout.prepare': 'payoutPrepare', 'payout.check': 'payoutCheck' })[p];

let nextKey = 1;
function toRows(def: ChainDefinition): Row[] {
  const keys = new Map<string, number>();
  return def.steps.map((s) => {
    const key = nextKey++;
    keys.set(s.code, key);
    return {
      key, code: s.code, kind: s.kind, permission: s.permission, assigneeRole: s.assigneeRole, slaKey: s.slaKey,
      when: s.when ? s.when.op : 'always',
      appraiser: s.differentFrom.includes(APPRAISER_OF_RECORD),
      refs: s.differentFrom.flatMap((r) => (keys.has(r) ? [keys.get(r)!] : [])),
    };
  });
}

/** The definition the rows describe; references to steps that are no longer earlier are dropped. */
export function rowsToDefinition(rows: Row[]): ChainDefinition {
  return {
    schemaVersion: 1,
    steps: rows.map((r, i) => {
      const earlier = new Map(rows.slice(0, i).map((x) => [x.key, x.code.trim().toUpperCase()]));
      return {
        code: r.code.trim().toUpperCase(), kind: r.kind, permission: r.permission, assigneeRole: r.assigneeRole, slaKey: r.slaKey,
        when: r.when === 'always' ? null : { field: 'amountPaise' as const, op: r.when, setting: 'approval.limits.ohMaxPaise' as const },
        differentFrom: [RAISER, ...(r.appraiser ? [APPRAISER_OF_RECORD] : []), ...r.refs.flatMap((k) => (earlier.has(k) ? [earlier.get(k)!] : []))],
      };
    }),
  };
}

/** Edits the chain of one request type; saving appends a new version (MD, audited). */
export function ChainEditor({ requestType, version, definition }: { requestType: string; version: number; definition: ChainDefinition }) {
  const t = useTranslations('workflow');
  const ta = useTranslations('workflow.admin');
  const tAll = useTranslations();
  const tc = useTranslations('common');
  const [rows, setRows] = useState<Row[]>(() => toRows(definition));
  const { state, pending, onSubmit } = useFormAction(addChainVersionAction, IDLE as ActionState, {
    prepare: (fd) => {
      fd.set('definition', JSON.stringify(rowsToDefinition(rows)));
    },
  });
  const set = (key: number, patch: Partial<Row>) => setRows(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const move = (i: number, by: -1 | 1) => {
    const next = [...rows];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    setRows(next);
  };
  const stepName = (code: string) => (t.has(`steps.${code}`) ? t(`steps.${code}`) : code || '…');
  const errors = state.status === 'error'
    ? Object.entries(state.fieldErrors ?? {}).map(([path, msg]) => {
      const m = /^steps\.(\d+)/.exec(path);
      return m ? `${ta('stepN', { n: Number(m[1]) + 1 })}: ${msg}` : msg;
    })
    : [];

  return (
    <form method="post" onSubmit={onSubmit} className="space-y-4" aria-label={ta('editTitle')}>
      <input type="hidden" name="requestType" value={requestType} />
      <input type="hidden" name="expectedVersion" value={version} />
      <p className="text-sm text-muted">{ta('editHint')}</p>
      <ol className="space-y-4">
        {rows.map((r, i) => {
          const p = `step-${r.key}`;
          return (
            <li key={r.key} className="space-y-3 rounded-lg border border-line p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold">{ta('stepN', { n: i + 1 })} · {stepName(r.code)}</h3>
                <div className="flex flex-wrap gap-2">
                  <Button variant="ghost" size="sm" disabled={i === 0} onClick={() => move(i, -1)} aria-label={ta('moveUp', { n: i + 1 })}>↑</Button>
                  <Button variant="ghost" size="sm" disabled={i === rows.length - 1} onClick={() => move(i, 1)} aria-label={ta('moveDown', { n: i + 1 })}>↓</Button>
                  <Button variant="ghost" size="sm" disabled={rows.length === 1} onClick={() => setRows(rows.filter((x) => x.key !== r.key))}>
                    {ta('removeStep', { n: i + 1 })}
                  </Button>
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <Field label={ta('code')} htmlFor={`${p}-code`} hint={ta('codeHint')}>
                  <Input id={`${p}-code`} value={r.code} onChange={(e) => set(r.key, { code: e.target.value.toUpperCase() })} autoCapitalize="characters" />
                </Field>
                <Field label={ta('kind')} htmlFor={`${p}-kind`}>
                  <Select id={`${p}-kind`} value={r.kind} onChange={(e) => set(r.key, { kind: e.target.value as StepKind })}>
                    {STEP_KINDS.map((k) => <option key={k} value={k}>{t(`kinds.${k}`)}</option>)}
                  </Select>
                </Field>
                <Field label={ta('permission')} htmlFor={`${p}-perm`}>
                  <Select id={`${p}-perm`} value={r.permission} onChange={(e) => set(r.key, { permission: e.target.value as StepPermission })}>
                    {STEP_PERMISSIONS.map((x) => <option key={x} value={x}>{t(`permissions.${permissionKey(x)}`)}</option>)}
                  </Select>
                </Field>
                <Field label={ta('role')} htmlFor={`${p}-role`}>
                  <Select id={`${p}-role`} value={r.assigneeRole} onChange={(e) => set(r.key, { assigneeRole: e.target.value as Role })}>
                    {ROLES.map((x) => <option key={x} value={x}>{tAll(`roles.${x}`)}</option>)}
                  </Select>
                </Field>
                <Field label={ta('slaKey')} htmlFor={`${p}-sla`}>
                  <Select id={`${p}-sla`} value={r.slaKey} onChange={(e) => set(r.key, { slaKey: e.target.value as SlaStepKey })}>
                    {SLA_STEP_KEYS.map((x) => <option key={x} value={x}>{t(`slaKeys.${x}`)}</option>)}
                  </Select>
                </Field>
                <Field label={ta('whenLabel')} htmlFor={`${p}-when`}>
                  <Select id={`${p}-when`} value={r.when} onChange={(e) => set(r.key, { when: e.target.value as When })}>
                    <option value="always">{ta('whenAlways')}</option>
                    <option value="LTE">{ta('whenLte')}</option>
                    <option value="GT">{ta('whenGt')}</option>
                  </Select>
                </Field>
              </div>
              <fieldset className="space-y-1">
                <legend className="text-sm font-medium">{ta('col.differentFrom')}</legend>
                <label className="flex min-h-11 items-center gap-2 text-sm">
                  <input type="checkbox" checked disabled className="size-4" /> {ta('differentFrom.RAISER')}
                </label>
                <label className="flex min-h-11 items-center gap-2 text-sm">
                  <input type="checkbox" className="size-4" checked={r.appraiser} onChange={(e) => set(r.key, { appraiser: e.target.checked })} />
                  {ta('differentFrom.APPRAISER_OF_RECORD')}
                </label>
                {rows.slice(0, i).map((e) => (
                  <label key={e.key} className="flex min-h-11 items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="size-4"
                      checked={r.refs.includes(e.key)}
                      onChange={(ev) => set(r.key, { refs: ev.target.checked ? [...r.refs, e.key] : r.refs.filter((k) => k !== e.key) })}
                    />
                    {stepName(e.code)}
                  </label>
                ))}
              </fieldset>
            </li>
          );
        })}
      </ol>
      <Button
        variant="secondary"
        className="w-full sm:w-auto"
        onClick={() => setRows([...rows, {
          key: nextKey++, code: '', kind: 'APPROVE', permission: 'requests.approve.oh', assigneeRole: 'OH', slaKey: 'approvalOh', when: 'always', appraiser: true, refs: [],
        }])}
      >
        {ta('addStep')}
      </Button>
      <Field label={ta('note')} htmlFor={`note-${requestType}`} hint={ta('noteHint')}>
        <Textarea id={`note-${requestType}`} name="note" rows={2} maxLength={500} />
      </Field>
      {state.status === 'error' && (
        <Alert tone="danger">
          <p>{errors.length ? ta('fixErrors') : state.message}</p>
          {errors.length > 0 && <ul className="mt-1 list-disc pl-5">{[...new Set(errors)].map((e) => <li key={e}>{e}</li>)}</ul>}
        </Alert>
      )}
      {state.status === 'ok' && <Alert tone="ok">{state.message}</Alert>}
      <ConfirmButton label={ta('save')} confirmLabel={ta('saveConfirm')} cancelLabel={tc('cancel')} variant="primary" resetKey={version} pending={pending} />
    </form>
  );
}
