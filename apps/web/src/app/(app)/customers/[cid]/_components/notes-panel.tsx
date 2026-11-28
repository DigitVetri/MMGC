'use client';
// Owner: T4. Notes tab: add a note (pin, @mention colleagues -> My actions), list with pin / unpin.
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Badge, Button, Field, Input, Textarea } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { addNoteAction, setNotePinnedAction } from '../actions';

export interface NoteView {
  id: string;
  body: string;
  pinned: boolean;
  authorName: string;
  when: string;
  mentions: string[];
}
export interface StaffPick { id: string; name: string }

const MAX_MATCHES = 8;

function MentionPicker({ staff, selected, onChange }: { staff: StaffPick[]; selected: StaffPick[]; onChange: (s: StaffPick[]) => void }) {
  const t = useTranslations('customer360.notes');
  const [q, setQ] = useState('');
  const id = useId();
  const matches = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return [];
    return staff.filter((s) => s.name.toLowerCase().includes(needle) && !selected.some((x) => x.id === s.id)).slice(0, MAX_MATCHES);
  }, [q, staff, selected]);
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium text-ink">{t('mention')}</legend>
      <p id={`${id}-hint`} className="text-xs text-muted">{t('mentionHint')}</p>
      {selected.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {selected.map((s) => (
            <li key={s.id}>
              <input type="hidden" name="mentionStaffIds" value={s.id} />
              <Button variant="secondary" size="sm" aria-label={t('mentionRemove', { name: s.name })} onClick={() => onChange(selected.filter((x) => x.id !== s.id))}>
                @{s.name} <span aria-hidden>✕</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
      <label htmlFor={`${id}-q`} className="sr-only">{t('mentionSearch')}</label>
      <Input
        id={`${id}-q`}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={t('mentionSearch')}
        autoComplete="off"
        aria-describedby={`${id}-hint`}
        className="max-w-sm"
        onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }}
      />
      {q.trim() !== '' && (
        matches.length === 0 ? <p className="text-xs text-muted" role="status">{t('mentionNone')}</p> : (
          <ul className="flex flex-wrap gap-2" aria-live="polite">
            {matches.map((s) => (
              <li key={s.id}>
                <Button variant="ghost" size="sm" aria-label={t('mentionAdd', { name: s.name })} onClick={() => { onChange([...selected, s]); setQ(''); }}>
                  + {s.name}
                </Button>
              </li>
            ))}
          </ul>
        )
      )}
    </fieldset>
  );
}

function AddNoteForm({ customerId, staff }: { customerId: string; staff: StaffPick[] }) {
  const t = useTranslations('customer360.notes');
  const { state, pending, onSubmit } = useFormAction(addNoteAction, IDLE as ActionState);
  const [selected, setSelected] = useState<StaffPick[]>([]);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.status !== 'ok') return;
    formRef.current?.reset();
    setSelected([]);
  }, [state]);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  return (
    <form ref={formRef} method="post" onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="customerId" value={customerId} />
      <Field label={t('body')} htmlFor="note-body" hint={t('bodyHint')} error={fe.body}>
        <Textarea id="note-body" name="body" required maxLength={4000} />
      </Field>
      <MentionPicker staff={staff} selected={selected} onChange={setSelected} />
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" name="pinned" className="size-4" />
        {t('pinNew')}
      </label>
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      {state.status === 'ok' && state.message && <Alert tone="ok">{state.message}</Alert>}
      <SubmitButton pending={pending}>{t('save')}</SubmitButton>
    </form>
  );
}

function PinButton({ note }: { note: NoteView }) {
  const t = useTranslations('customer360.notes');
  const { state, pending, onSubmit } = useFormAction(setNotePinnedAction, IDLE as ActionState);
  return (
    <form method="post" onSubmit={onSubmit} className="inline">
      <input type="hidden" name="noteId" value={note.id} />
      <input type="hidden" name="pinned" value={note.pinned ? 'false' : 'true'} />
      <Button
        type="submit"
        variant="ghost"
        size="sm"
        disabled={pending}
        aria-label={note.pinned ? t('unpinLabel', { author: note.authorName }) : t('pinLabel', { author: note.authorName })}
      >
        {note.pinned ? t('unpin') : t('pin')}
      </Button>
      {state.status === 'error' && <span role="alert" className="ml-2 text-xs text-danger">{state.message}</span>}
    </form>
  );
}

export function NotesPanel({ customerId, notes, staff, headingLevel }: { customerId: string; notes: NoteView[]; staff: StaffPick[]; headingLevel: 2 | 3 }) {
  const t = useTranslations('customer360.notes');
  const H = headingLevel === 2 ? 'h3' : 'h4';
  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <H className="font-serif text-lg text-ink">{t('add')}</H>
        <AddNoteForm customerId={customerId} staff={staff} />
      </section>
      {notes.length === 0 ? <p className="text-sm text-muted">{t('empty')}</p> : (
        <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
          {notes.map((n) => (
            <li key={n.id} className="space-y-2 px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-muted">
                  {n.pinned && <span className="mr-2"><Badge tone="gold">{t('pinned')}</Badge></span>}
                  {t('byOn', { author: n.authorName, when: n.when })}
                </p>
                <PinButton note={n} />
              </div>
              <p className="whitespace-pre-wrap text-sm text-ink">{n.body}</p>
              {n.mentions.length > 0 && <p className="text-xs text-muted">{t('mentioned', { names: n.mentions.join(', ') })}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
