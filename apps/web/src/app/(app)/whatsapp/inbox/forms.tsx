'use client';
import { useTranslations } from 'next-intl';
import { Field, Input, Select, Textarea } from '@mmgc/ui';
import { ActionForm } from '../../funding/forms';
import { fileInboundAction, inboundDoneAction, replyAction } from '../actions';

export function DoneForm({ id }: { id: string }) {
  const t = useTranslations('whatsapp');
  return <ActionForm action={inboundDoneAction} hidden={{ id }} submit={t('markDone')} />;
}

export function FileForm({ id, cid, types }: { id: string; cid: string | null; types: readonly string[] }) {
  const t = useTranslations('whatsapp');
  return (
    <ActionForm action={fileInboundAction} hidden={{ id }} submit={t('file')}>
      <Field label={t('docType')} htmlFor={`ft-${id}`}>
        <Select id={`ft-${id}`} name="type" required defaultValue=""><option value="" disabled>—</option>{types.map((x) => <option key={x} value={x}>{x}</option>)}</Select>
      </Field>
      <Field label={t('cid')} htmlFor={`fc-${id}`}><Input id={`fc-${id}`} name="cid" required maxLength={20} defaultValue={cid ?? ''} /></Field>
    </ActionForm>
  );
}

export function ReplyForm({ id }: { id: string }) {
  const t = useTranslations('whatsapp');
  return (
    <ActionForm action={replyAction} hidden={{ id }} submit={t('reply')}>
      <Field label={t('replyText')} htmlFor={`rp-${id}`} hint={t('replyHint')}><Textarea id={`rp-${id}`} name="text" rows={2} maxLength={1000} required /></Field>
    </ActionForm>
  );
}
