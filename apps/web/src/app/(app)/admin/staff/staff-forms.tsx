'use client';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { DEPARTMENTS, ROLES, type Department, type Role } from '@mmgc/domain';
import { Alert, Field, Input, Select } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import {
  createStaffAction, resetPasskeysAction, resetPinAction, resetTotpAction, setActiveAction, setRolesAction, updateStaffAction,
} from './actions';

export interface BranchOption { id: string; name: string }
export interface StaffDetailData {
  id: string;
  name: string;
  mobile: string;
  branchId: string;
  department: Department;
  isDepartmentHead: boolean;
  active: boolean;
  roles: Role[];
  passkeyCount: number;
}

function Result({ state }: { state: ActionState }) {
  if (state.status === 'error') return <Alert tone="danger">{state.message}</Alert>;
  if (state.status === 'ok' && state.message) return <Alert tone="ok">{state.message}</Alert>;
  return null;
}

function DetailFields({ branches, defaults, fieldErrors }: { branches: BranchOption[]; defaults?: Partial<StaffDetailData>; fieldErrors: Record<string, string> }) {
  const t = useTranslations();
  return (
    <>
      <Field label={t('staff.name')} htmlFor="name" error={fieldErrors.name}>
        <Input id="name" name="name" defaultValue={defaults?.name} required aria-invalid={!!fieldErrors.name} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('staff.branch')} htmlFor="branchId" error={fieldErrors.branchId}>
          <Select id="branchId" name="branchId" defaultValue={defaults?.branchId ?? branches[0]?.id}>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
        <Field label={t('staff.department')} htmlFor="department" error={fieldErrors.department}>
          <Select id="department" name="department" defaultValue={defaults?.department ?? 'OPERATIONS'}>
            {DEPARTMENTS.map((d) => <option key={d} value={d}>{t(`departments.${d}`)}</option>)}
          </Select>
        </Field>
      </div>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" name="isDepartmentHead" defaultChecked={defaults?.isDepartmentHead} className="size-4" />
        {t('staff.isHead')}
      </label>
    </>
  );
}

/** `privileged`: roles only an MD may grant (from the server's PRIVILEGED_ROLES, so the screen and the rule never differ). */
function RoleChecks({ selected, canGrantPrivileged, privileged, error }: { selected: Role[]; canGrantPrivileged: boolean; privileged: readonly Role[]; error?: string }) {
  const t = useTranslations();
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{t('staff.roles')}</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {ROLES.map((r) => {
          const locked = privileged.includes(r) && !canGrantPrivileged;
          return (
            <label key={r} className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" name="roles" value={r} defaultChecked={selected.includes(r)} disabled={locked} className="size-4" />
              {t(`roles.${r}`)}
            </label>
          );
        })}
      </div>
      {!canGrantPrivileged && <p className="text-xs text-muted">{t('staff.privilegedHint')}</p>}
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </fieldset>
  );
}

export function CreateStaffForm({ branches, canGrantPrivileged, privilegedRoles }: { branches: BranchOption[]; canGrantPrivileged: boolean; privilegedRoles: readonly Role[] }) {
  const t = useTranslations();
  const { state, pending, onSubmit } = useFormAction(createStaffAction, IDLE as ActionState<{ staffId: string; starterPin: string; name: string }>);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  if (state.status === 'ok' && state.data) {
    return (
      <div className="space-y-4">
        <Alert tone="ok">{t('staff.starterPinNotice', { name: state.data.name, pin: state.data.starterPin })}</Alert>
        <p className="text-sm text-muted">{t('staff.starterPinOnce')}</p>
        <Link className="text-sm text-accent underline" href={`/admin/staff?open=${state.data.staffId}`} scroll={false} replace>
          {t('staff.openStaff')}
        </Link>
      </div>
    );
  }
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-4">
      <DetailFields branches={branches} fieldErrors={fe} />
      <Field label={t('staff.mobile')} htmlFor="mobile" error={fe.mobile}>
        <Input id="mobile" name="mobile" inputMode="tel" required aria-invalid={!!fe.mobile} />
      </Field>
      <RoleChecks selected={[]} canGrantPrivileged={canGrantPrivileged} privileged={privilegedRoles} error={fe.roles} />
      {state.status === 'error' && !Object.keys(fe).length && <Alert tone="danger">{state.message}</Alert>}
      <SubmitButton pending={pending}>{t('staff.create')}</SubmitButton>
    </form>
  );
}

export function StaffDetail({
  staff, branches, canGrantPrivileged, privilegedRoles, isSelf,
}: { staff: StaffDetailData; branches: BranchOption[]; canGrantPrivileged: boolean; privilegedRoles: readonly Role[]; isSelf: boolean }) {
  const t = useTranslations();
  const { state: upd, pending: updPending, onSubmit: updSubmit } = useFormAction(updateStaffAction, IDLE as ActionState);
  const { state: roles, pending: rolesPending, onSubmit: rolesSubmit } = useFormAction(setRolesAction, IDLE as ActionState);
  const { state: pin, pending: pinPending, onSubmit: pinSubmit } = useFormAction(resetPinAction, IDLE as ActionState<{ starterPin: string }>);
  const { state: totp, pending: totpPending, onSubmit: totpSubmit } = useFormAction(resetTotpAction, IDLE as ActionState);
  const { state: pk, pending: pkPending, onSubmit: pkSubmit } = useFormAction(resetPasskeysAction, IDLE as ActionState);
  const { state: act, pending: actPending, onSubmit: actSubmit } = useFormAction(setActiveAction, IDLE as ActionState);
  const hidden = <input type="hidden" name="staffId" value={staff.id} />;
  const fe = upd.status === 'error' ? upd.fieldErrors ?? {} : {};

  return (
    <div className="space-y-8">
      <p className="text-sm text-muted tabular-nums">{staff.mobile}</p>
      {isSelf && <Alert tone="info">{t('staff.selfNote')}</Alert>}

      {!isSelf && (
        <section className="space-y-4">
          <h3 className="font-serif text-lg">{t('staff.details')}</h3>
          <form method="post" onSubmit={updSubmit} className="space-y-4">
            {hidden}
            <DetailFields branches={branches} defaults={staff} fieldErrors={fe} />
            <Result state={upd} />
            <SubmitButton variant="secondary" pending={updPending}>{t('staff.saveDetails')}</SubmitButton>
          </form>
        </section>
      )}

      {!isSelf && (
        <section className="space-y-4">
          <h3 className="font-serif text-lg">{t('staff.rolesTitle')}</h3>
          <form method="post" onSubmit={rolesSubmit} className="space-y-4">
            {hidden}
            <RoleChecks selected={staff.roles} canGrantPrivileged={canGrantPrivileged} privileged={privilegedRoles} />
            <Result state={roles} />
            <SubmitButton variant="secondary" pending={rolesPending}>{t('staff.saveRoles')}</SubmitButton>
          </form>
        </section>
      )}

      {!isSelf && (
        <section className="space-y-3">
          <h3 className="font-serif text-lg">{t('staff.security')}</h3>
          <form method="post" onSubmit={pinSubmit} className="space-y-2">
            {hidden}
            <ConfirmButton label={t('staff.resetPin')} confirmLabel={t('staff.resetPinConfirm')} cancelLabel={t('common.cancel')} resetKey={staff.id} pending={pinPending} />
            {pin.status === 'ok' && pin.data && (
              <Alert tone="ok">{t('staff.starterPinNotice', { name: staff.name, pin: pin.data.starterPin })}</Alert>
            )}
            {pin.status === 'error' && <Alert tone="danger">{pin.message}</Alert>}
          </form>
          <form method="post" onSubmit={totpSubmit} className="space-y-2">
            {hidden}
            <ConfirmButton label={t('staff.reset2fa')} confirmLabel={t('staff.reset2faConfirm')} cancelLabel={t('common.cancel')} resetKey={staff.id} pending={totpPending} />
            <Result state={totp} />
          </form>
          <form method="post" onSubmit={pkSubmit} className="space-y-2">
            {hidden}
            <p className="text-sm text-muted tabular-nums">{t('staff.passkeyDevices', { count: staff.passkeyCount })}</p>
            <ConfirmButton label={t('staff.removeAllDevices')} confirmLabel={t('staff.removeAllDevicesConfirm')} cancelLabel={t('common.cancel')} resetKey={staff.id} pending={pkPending} />
            <Result state={pk} />
          </form>
          <form method="post" onSubmit={actSubmit} className="space-y-2">
            {hidden}
            <input type="hidden" name="active" value={staff.active ? 'false' : 'true'} />
            {staff.active ? (
              <ConfirmButton label={t('staff.deactivate')} confirmLabel={t('staff.deactivateConfirm')} cancelLabel={t('common.cancel')} resetKey={staff.id} pending={actPending} />
            ) : (
              <SubmitButton variant="secondary" pending={actPending}>{t('staff.activate')}</SubmitButton>
            )}
            <Result state={act} />
          </form>
        </section>
      )}
    </div>
  );
}
