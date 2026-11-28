'use client';
// Owner: 3a track E. The agreement wording editor: placeholders inserted at the cursor, preview (PDF shown inline from
// the action's bytes — nothing is stored) and save as the next version.
import { useEffect, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Button, Field, Input, Textarea } from '@mmgc/ui';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { templateAction, type TemplateActionData } from './actions';

export interface TemplateEditorProps {
  language: 'en' | 'ta';
  initialBody: string;
  initialDraft: boolean;
  /** Highest saved version for this language (0 = none); the save refuses if someone saved since. */
  expectedVersion: number;
  placeholders: { name: string; description: string }[];
}

export function TemplateEditor({ language, initialBody, initialDraft, expectedVersion, placeholders }: TemplateEditorProps) {
  const t = useTranslations('pdf');
  const { state, pending, onSubmit } = useFormAction(templateAction, IDLE as ActionState<TemplateActionData>);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  const token = (name: string) => `{{${name}}}`;

  // The latest preview as a blob URL (revoked when replaced or on unmount).
  const pdfBase64 = state.status === 'ok' ? state.data?.previewPdfBase64 : undefined;
  const previewUrl = useMemo(() => {
    if (!pdfBase64) return null;
    const bin = atob(pdfBase64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  }, [pdfBase64]);
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);

  const insert = (name: string) => {
    const el = document.getElementById('tpl-body');
    if (!(el instanceof HTMLTextAreaElement)) return;
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? start;
    el.setRangeText(token(name), start, end, 'end');
    el.focus();
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
      <form method="post" onSubmit={onSubmit} className="min-w-0 space-y-4">
        <input type="hidden" name="kind" value="LOAN_AGREEMENT" />
        <input type="hidden" name="language" value={language} />
        <input type="hidden" name="expectedVersion" value={expectedVersion} />
        <Field
          label={t('body')}
          htmlFor="tpl-body"
          error={fe.body}
          hint={t('bodyHint', { jewelTable: token('jewelTable'), schemeTerms: token('schemeTerms') })}
        >
          <Textarea
            id="tpl-body"
            name="body"
            defaultValue={initialBody}
            rows={20}
            lang={language === 'ta' ? 'ta' : 'en'}
            spellCheck
            required
            className="font-mono leading-relaxed"
          />
        </Field>
        <div className="flex min-h-11 items-start gap-3">
          <input id="tpl-draft" type="checkbox" name="isDraft" defaultChecked={initialDraft} className="mt-1 size-5 shrink-0 accent-navy" aria-describedby="tpl-draft-hint" />
          <label htmlFor="tpl-draft" className="text-sm">
            <span className="font-medium text-ink">{t('isDraft')}</span>
            <span id="tpl-draft-hint" className="block text-xs text-muted">{t('isDraftHint')}</span>
          </label>
        </div>
        <Field label={t('note')} htmlFor="tpl-note" error={fe.note} hint={t('noteHint')}>
          <Input id="tpl-note" name="note" maxLength={500} />
        </Field>
        {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
        {state.status === 'ok' && state.message && <Alert tone="ok">{state.message}</Alert>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" name="intent" value="preview" variant="secondary" disabled={pending} aria-busy={pending}>{t('preview')}</Button>
          <Button type="submit" name="intent" value="save" disabled={pending} aria-busy={pending}>{t('save', { version: expectedVersion + 1 })}</Button>
        </div>
        {previewUrl && (
          <section aria-labelledby="tpl-preview-title" className="space-y-2">
            <h3 id="tpl-preview-title" className="font-serif text-lg text-ink">{t('previewTitle')}</h3>
            <p className="text-sm text-muted">{t('previewHint')}</p>
            <a href={previewUrl} target="_blank" rel="noopener" className="inline-flex min-h-11 items-center text-sm text-accent underline underline-offset-2">
              {t('openPreview')}
            </a>
            <iframe title={t('previewFrame')} src={previewUrl} className="h-[70vh] w-full rounded-lg border border-line bg-surface" />
          </section>
        )}
      </form>
      <aside aria-labelledby="tpl-ph-title" className="min-w-0 space-y-2">
        <h3 id="tpl-ph-title" className="font-serif text-lg text-ink">{t('placeholdersTitle')}</h3>
        <p className="text-xs text-muted">{t('placeholdersHint')}</p>
        <ul className="space-y-1">
          {placeholders.map((p) => (
            <li key={p.name}>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => insert(p.name)}
                className="h-auto min-h-11 w-full flex-col items-start justify-start gap-0 py-1.5 text-left sm:h-auto sm:min-h-8"
              >
                <code className="font-mono text-xs text-navy">{token(p.name)}</code>
                <span className="text-xs font-normal text-muted">{p.description}</span>
              </Button>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
}
