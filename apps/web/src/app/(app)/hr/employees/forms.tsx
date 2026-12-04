'use client';
import { useTranslations } from 'next-intl';
import { Field, Input, Select, Textarea } from '@mmgc/ui';
import { ActionForm } from '../../funding/forms';
import {
  createEmployeeAction, decideChangeAction, linkLoginAction, requestChangeAction, revealSecretAction, storeSecretAction, verifyBankAction,
} from './actions';

type Opt = { id: string; name: string };

export function CreateEmployeeForm({ branches, heads, departments, today }: { branches: Opt[]; heads: Opt[]; departments: readonly string[]; today: string }) {
  const t = useTranslations('hr.employees');
  return (
    <details><summary className="cursor-pointer text-sm font-medium">{t('add')}</summary>
      <ActionForm action={createEmployeeAction} hidden={{}} submit={t('add')}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('name')} htmlFor="ce-n"><Input id="ce-n" name="fullName" required minLength={2} /></Field>
          <Field label={t('mobile')} htmlFor="ce-m"><Input id="ce-m" name="mobile" inputMode="numeric" pattern="[6-9][0-9]{9}" required /></Field>
          <Field label={t('branch')} htmlFor="ce-b"><Select id="ce-b" name="branchId" required>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
          <Field label={t('department')} htmlFor="ce-d"><Select id="ce-d" name="department" required>{departments.map((d) => <option key={d} value={d}>{d}</option>)}</Select></Field>
          <Field label={t('designation')} htmlFor="ce-g"><Input id="ce-g" name="designation" required /></Field>
          <Field label={t('head')} htmlFor="ce-h"><Select id="ce-h" name="reportingHeadId" defaultValue=""><option value="">{t('none')}</option>{heads.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</Select></Field>
          <Field label={t('joinDate')} htmlFor="ce-j"><Input id="ce-j" name="joinDate" type="date" defaultValue={today} required /></Field>
        </div>
      </ActionForm>
    </details>
  );
}

export function StoreSecretForm({ employeeId, code }: { employeeId: string; code: string }) {
  const t = useTranslations('hr.employees');
  return (
    <details><summary className="cursor-pointer text-sm font-medium">{t('addNumber')}</summary>
      <ActionForm action={storeSecretAction} hidden={{ employeeId, code }} submit={t('save')}>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={t('kind')} htmlFor="ss-k"><Select id="ss-k" name="kind" required>{(['PAN', 'AADHAAR', 'BANK_ACCOUNT', 'UAN', 'ESI_IP'] as const).map((k) => <option key={k} value={k}>{t(`kinds.${k}`)}</option>)}</Select></Field>
          <Field label={t('number')} htmlFor="ss-v"><Input id="ss-v" name="value" autoComplete="off" required /></Field>
          <Field label={t('ifsc')} htmlFor="ss-i"><Input id="ss-i" name="ifsc" autoComplete="off" /></Field>
        </div>
      </ActionForm>
    </details>
  );
}

export function RevealForm({ secretId }: { secretId: string }) {
  const t = useTranslations('hr.employees');
  return (
    <details><summary className="cursor-pointer text-xs">{t('reveal')}</summary>
      <ActionForm action={revealSecretAction} hidden={{ secretId }} submit={t('reveal')} keepOpen>
        <Field label={t('why')} htmlFor={`rv-${secretId}`}><Input id={`rv-${secretId}`} name="reason" minLength={3} required /></Field>
      </ActionForm>
    </details>
  );
}

export function VerifyBankForm({ secretId, code }: { secretId: string; code: string }) {
  const t = useTranslations('hr.employees');
  return <ActionForm action={verifyBankAction} hidden={{ secretId, code }} submit={t('verify')} />;
}

export function LinkLoginForm({ employeeId, code, logins }: { employeeId: string; code: string; logins: Opt[] }) {
  const t = useTranslations('hr.employees');
  return (
    <ActionForm action={linkLoginAction} hidden={{ employeeId, code }} submit={t('link')}>
      <Field label={t('login')} htmlFor="ll-s"><Select id="ll-s" name="staffId" required defaultValue=""><option value="" disabled>{t('choose')}</option>{logins.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
    </ActionForm>
  );
}

export function DecideChangeForm({ requestId }: { requestId: string }) {
  const t = useTranslations('hr.employees');
  return (
    <div className="flex flex-wrap gap-2">
      <ActionForm action={decideChangeAction} hidden={{ requestId, decision: 'APPROVE' }} submit={t('approve')} />
      <details><summary className="cursor-pointer text-xs">{t('reject')}</summary>
        <ActionForm action={decideChangeAction} hidden={{ requestId, decision: 'REJECT' }} submit={t('reject')} variant="danger">
          <Field label={t('why')} htmlFor={`dc-${requestId}`}><Textarea id={`dc-${requestId}`} name="reason" rows={2} minLength={3} required /></Field>
        </ActionForm>
      </details>
    </div>
  );
}

export function RequestChangeForm() {
  const t = useTranslations('hr.employees');
  return (
    <ActionForm action={requestChangeAction} hidden={{}} submit={t('askHr')}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('field')} htmlFor="rc-f"><Select id="rc-f" name="field" required>{(['mobile', 'presentAddress', 'emergencyContactName', 'emergencyContactPhone'] as const).map((f) => <option key={f} value={f}>{t(`fields.${f}`)}</option>)}</Select></Field>
        <Field label={t('newValue')} htmlFor="rc-v"><Input id="rc-v" name="newValue" required minLength={2} /></Field>
      </div>
    </ActionForm>
  );
}
