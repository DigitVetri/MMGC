'use client';
import type { ReactNode } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { DEPARTMENTS, ROLES, type Department, type Role } from '@mmgc/domain';
import { Alert, Button, Field, Input, Select } from '@mmgc/ui';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { saveEscalationSettingAction } from './actions';

export interface SettingMeta { version: number; updatedBy: string | null; updatedAt: string | null }

const s = (fd: FormData, k: string) => String(fd.get(k) ?? '');

/** Saves one setting as a new version (the server refuses a save on top of a newer one). Keeps input on errors. */
function SettingForm({ settingKey, meta, build, unsetText, children }: { settingKey: string; meta: SettingMeta; build: (fd: FormData) => unknown; unsetText?: string; children: ReactNode }) {
  const t = useTranslations('settings');
  const tc = useTranslations('common');
  const format = useFormatter();
  const { state, pending, clientError, onSubmit } = useFormAction(saveEscalationSettingAction, IDLE as ActionState, {
    prepare: (fd) => {
      fd.set('value', JSON.stringify(build(fd)));
      fd.set('key', settingKey);
    },
  });
  const serverError = state.status === 'error'
    ? [state.message, ...Object.values(state.fieldErrors ?? {})].filter((m, i, a) => a.indexOf(m) === i).join(' ')
    : null;
  const id = settingKey.replace(/\W/g, '-');
  return (
    <form key={meta.version} method="post" onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="expectedVersion" value={meta.version} />
      {children}
      <Field label={t('reason')} htmlFor={`${id}-reason`}>
        <Input id={`${id}-reason`} name="reason" placeholder={t('reasonHint')} />
      </Field>
      {(clientError || serverError) && <Alert tone="danger">{clientError ?? serverError}</Alert>}
      {state.status === 'ok' && <Alert tone="ok">{state.message}</Alert>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted">
          {meta.version && meta.updatedAt
            ? t('lastChanged', { version: meta.version, name: meta.updatedBy ?? '—', date: format.dateTime(new Date(meta.updatedAt), { dateStyle: 'medium', timeStyle: 'short' }) })
            : unsetText ?? t('usingDefault')}
        </p>
        <Button type="submit" disabled={pending} aria-busy={pending}>{pending ? tc('saving') : tc('save')}</Button>
      </div>
    </form>
  );
}

/**
 * org.roleDepartments (required, no default): which department each role belongs to, so an overdue step can reach
 * the head of that department. Roles left on "no department" are not in the map.
 */
export function RoleDepartmentsForm({ value, meta }: { value: Partial<Record<Role, Department>> | null; meta: SettingMeta }) {
  const t = useTranslations('workflow.escalationSettings');
  const tAll = useTranslations();
  return (
    <SettingForm
      settingKey="org.roleDepartments"
      meta={meta}
      unsetText={t('notSetShort')}
      build={(fd) => Object.fromEntries(ROLES.flatMap((r) => (s(fd, `dept-${r}`) ? [[r, s(fd, `dept-${r}`)]] : [])))}
    >
      {value === null && <Alert tone="warn">{t('notSet')}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2">
        {ROLES.map((r) => (
          <Field key={r} label={tAll(`roles.${r}`)} htmlFor={`dept-${r}`}>
            <Select id={`dept-${r}`} name={`dept-${r}`} defaultValue={value?.[r] ?? ''}>
              <option value="">{t('noDepartment')}</option>
              {DEPARTMENTS.map((d) => <option key={d} value={d}>{tAll(`departments.${d}`)}</option>)}
            </Select>
          </Field>
        ))}
      </div>
    </SettingForm>
  );
}

/** workflow.escalation: hours after the deadline for each level. */
export function EscalationThresholdsForm({ value, meta }: { value: { personAfterHours: number; departmentHeadAfterHours: number; ohAfterHours: number }; meta: SettingMeta }) {
  const t = useTranslations('workflow.escalationSettings');
  const ts = useTranslations('settings');
  const int = (fd: FormData, k: string, field: string) => {
    const v = s(fd, k).trim();
    if (!/^\d+$/.test(v) || !Number.isSafeInteger(Number(v))) throw new Error(ts('wholeNumber', { field }));
    return Number(v);
  };
  return (
    <SettingForm
      settingKey="workflow.escalation"
      meta={meta}
      unsetText={t('placeholder')}
      build={(fd) => ({
        personAfterHours: int(fd, 'esc-person', t('personAfter')),
        departmentHeadAfterHours: int(fd, 'esc-head', t('headAfter')),
        ohAfterHours: int(fd, 'esc-oh', t('ohAfter')),
      })}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('personAfter')} htmlFor="esc-person"><Input id="esc-person" name="esc-person" inputMode="numeric" defaultValue={value.personAfterHours} /></Field>
        <Field label={t('headAfter')} htmlFor="esc-head"><Input id="esc-head" name="esc-head" inputMode="numeric" defaultValue={value.departmentHeadAfterHours} /></Field>
        <Field label={t('ohAfter')} htmlFor="esc-oh"><Input id="esc-oh" name="esc-oh" inputMode="numeric" defaultValue={value.ohAfterHours} /></Field>
      </div>
    </SettingForm>
  );
}
