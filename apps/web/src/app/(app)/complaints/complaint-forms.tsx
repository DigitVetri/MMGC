'use client';
// Owner: T4. Open / update complaint forms (used on /complaints and on the Customer 360 overview).
import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { COMPLAINT_CATEGORIES, type ComplaintStatus } from '@mmgc/domain';
import { Alert, Field, Input, Select, Textarea } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { openComplaintAction, updateComplaintAction } from './actions';

export interface StaffOptionView { id: string; name: string }

export interface ComplaintView {
  id: string;
  cid: string;
  customerName: string;
  category: string;
  description: string;
  ownerStaffId: string | null;
  dueDate: string;
  status: ComplaintStatus;
  resolution: string | null;
  overdue: boolean;
  version: number;
}

function OwnerSelect({ id, owners, defaultValue, error }: { id: string; owners: StaffOptionView[]; defaultValue?: string | null; error?: string }) {
  const t = useTranslations('relationships.complaints');
  return (
    <Field label={t('owner')} htmlFor={id} hint={t('ownerHint')} error={error}>
      <Select id={id} name="ownerStaffId" defaultValue={defaultValue ?? ''}>
        <option value="">{t('noOwner')}</option>
        {owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </Select>
    </Field>
  );
}

/** `customerId` given (Customer 360): the customer is fixed. Otherwise staff type the CID. */
export function OpenComplaintForm({
  customerId, owners, defaultDue, idPrefix = 'complaint',
}: { customerId?: string; owners: StaffOptionView[]; defaultDue: string; idPrefix?: string }) {
  const t = useTranslations('relationships.complaints');
  const { state, pending, onSubmit } = useFormAction(openComplaintAction, IDLE as ActionState<{ complaintId: string }>);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => { if (state.status === 'ok') formRef.current?.reset(); }, [state]);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  const id = (k: string) => `${idPrefix}-${k}`;
  return (
    <form ref={formRef} method="post" onSubmit={onSubmit} className="space-y-4">
      {customerId ? <input type="hidden" name="customerId" value={customerId} /> : (
        <Field label={t('cid')} htmlFor={id('cid')} hint={t('cidHint')} error={fe.cid}>
          <Input id={id('cid')} name="cid" required autoComplete="off" className="uppercase" />
        </Field>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('category')} htmlFor={id('category')} error={fe.category}>
          <Select id={id('category')} name="category" defaultValue="SERVICE">
            {COMPLAINT_CATEGORIES.map((c) => <option key={c} value={c}>{t(`categories.${c}`)}</option>)}
          </Select>
        </Field>
        <Field label={t('dueDate')} htmlFor={id('dueDate')} error={fe.dueDate}>
          <Input id={id('dueDate')} name="dueDate" type="date" required defaultValue={defaultDue} />
        </Field>
      </div>
      <Field label={t('description')} htmlFor={id('description')} error={fe.description}>
        <Textarea id={id('description')} name="description" required maxLength={2000} />
      </Field>
      <OwnerSelect id={id('owner')} owners={owners} error={fe.ownerStaffId} />
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      {state.status === 'ok' && (
        <Alert tone="ok">
          {state.message}{' '}
          {!customerId && state.data && (
            <Link className="underline" href={`/complaints?open=${state.data.complaintId}`} replace scroll={false}>{t('openIt')}</Link>
          )}
        </Alert>
      )}
      <SubmitButton pending={pending}>{t('save')}</SubmitButton>
    </form>
  );
}

export function ComplaintDetailForm({
  complaint, owners, nextStatuses,
}: { complaint: ComplaintView; owners: StaffOptionView[]; nextStatuses: readonly ComplaintStatus[] }) {
  const t = useTranslations('relationships.complaints');
  const { state, pending, onSubmit } = useFormAction(updateComplaintAction, IDLE as ActionState);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  const closed = complaint.status === 'CLOSED';
  const statuses = [complaint.status, ...nextStatuses];
  return (
    <div className="space-y-4">
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-muted">{t('customer')}</dt>
          <dd><Link className="text-accent underline" href={`/customers/${complaint.cid}`}>{complaint.customerName} · {complaint.cid}</Link></dd>
        </div>
        <div>
          <dt className="text-muted">{t('category')}</dt>
          <dd>{t(`categories.${complaint.category}`)}</dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="text-muted">{t('description')}</dt>
          <dd className="whitespace-pre-wrap">{complaint.description}</dd>
        </div>
      </dl>
      {closed ? (
        <>
          <Alert tone="info">{t('closedNote')}</Alert>
          {complaint.resolution && <p className="whitespace-pre-wrap text-sm"><span className="text-muted">{t('resolution')}: </span>{complaint.resolution}</p>}
        </>
      ) : (
        <form method="post" onSubmit={onSubmit} className="space-y-4">
          <input type="hidden" name="complaintId" value={complaint.id} />
          <input type="hidden" name="version" value={complaint.version} />
          <input type="hidden" name="currentStatus" value={complaint.status} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('status')} htmlFor="complaint-status" error={fe.status}>
              <Select id="complaint-status" name="status" defaultValue={complaint.status}>
                {statuses.map((s) => <option key={s} value={s}>{t(`statuses.${s}`)}</option>)}
              </Select>
            </Field>
            <Field label={t('dueDate')} htmlFor="complaint-due" error={fe.dueDate}>
              <Input id="complaint-due" name="dueDate" type="date" required defaultValue={complaint.dueDate} />
            </Field>
          </div>
          <OwnerSelect id="complaint-owner" owners={owners} defaultValue={complaint.ownerStaffId} error={fe.ownerStaffId} />
          <Field label={t('resolution')} htmlFor="complaint-resolution" hint={t('resolutionHint')} error={fe.resolution}>
            <Textarea id="complaint-resolution" name="resolution" maxLength={2000} defaultValue={complaint.resolution ?? ''} />
          </Field>
          {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
          {state.status === 'ok' && state.message && <Alert tone="ok">{state.message}</Alert>}
          <SubmitButton pending={pending}>{t('update')}</SubmitButton>
        </form>
      )}
    </div>
  );
}
