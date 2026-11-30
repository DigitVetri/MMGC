'use client';
import { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { ImportTargetField, MappingSuggestion } from '@mmgc/imports';
import { LOAN_TYPES } from '@mmgc/domain';
import { Alert, Badge, Button, Field, Input, Select } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { confirmMappingAction, suggestWithAiAction } from '../actions';

export interface MappingSheet { sheet: string; headers: string[]; dataRowCount: number; hidden?: boolean }
type Source = MappingSuggestion['source'] | 'SAVED';
interface Cell { field: ImportTargetField | null; source: Source; reason: string }

export interface MappingFormProps {
  batchId: string;
  version: number;
  sheets: MappingSheet[];
  suggestions: MappingSuggestion[];
  /** The mapping a person confirmed earlier (wins over suggestions). */
  saved: { columns: Record<string, Record<string, ImportTargetField | null>>; options: { asOfDate: string | null; defaultBranchCode: string | null; defaultConcernCode: string | null; defaultLoanType: string | null } } | null;
  samples: Record<string, Record<string, string[]>>;
  fields: ImportTargetField[];
  branches: { code: string; name: string }[];
  concerns: { code: string; name: string }[];
  aiOn: boolean;
}

const REQUIRED: ImportTargetField[] = ['cid', 'subHead', 'pendingPrincipal'];
const TONE: Record<Source, 'navy' | 'gold' | 'ok' | 'neutral'> = { RULE: 'navy', TEMPLATE: 'ok', AI: 'gold', NONE: 'neutral', SAVED: 'ok' };

function initialCells(p: MappingFormProps): Record<string, Record<string, Cell>> {
  const out: Record<string, Record<string, Cell>> = {};
  for (const s of p.sheets) {
    out[s.sheet] = {};
    for (const h of s.headers) {
      const saved = p.saved?.columns[s.sheet];
      const sug = p.suggestions.find((x) => x.sheet === s.sheet && x.header === h);
      out[s.sheet]![h] = saved
        ? { field: saved[h] ?? null, source: 'SAVED', reason: '' }
        : { field: sug?.field ?? null, source: sug?.source ?? 'NONE', reason: sug?.reason ?? '' };
    }
  }
  return out;
}

function initialIncluded(p: MappingFormProps, cells: Record<string, Record<string, Cell>>): Record<string, boolean> {
  return Object.fromEntries(p.sheets.map((s) => {
    if (p.saved) return [s.sheet, s.sheet in p.saved.columns];
    // Hidden sheets start unticked (a person ticks them on purpose).
    if (s.hidden) return [s.sheet, false];
    const fields = new Set(Object.values(cells[s.sheet]!).map((c) => c.field));
    return [s.sheet, REQUIRED.every((f) => fields.has(f))];
  }));
}

/** Every column gets a decision (a field or "Do not import"); the person confirms; nothing is used before that. */
export function MappingForm(props: MappingFormProps) {
  const t = useTranslations('import');
  const tl = useTranslations('loanTypes');
  const router = useRouter();
  const [cells, setCells] = useState(() => initialCells(props));
  const [included, setIncluded] = useState(() => initialIncluded(props, cells));
  const [aiMessage, setAiMessage] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);
  const [aiPending, startAi] = useTransition();
  const opts = props.saved?.options;

  const { state, pending, clientError, onSubmit } = useFormAction(confirmMappingAction, IDLE as ActionState, {
    prepare: (fd) => {
      const columns: Record<string, Record<string, ImportTargetField | null>> = {};
      for (const s of props.sheets) {
        if (!included[s.sheet]) continue;
        columns[s.sheet] = Object.fromEntries(s.headers.map((h) => [h, cells[s.sheet]![h]!.field]));
      }
      if (Object.keys(columns).length === 0) throw new Error(t('mapping.noSheet'));
      const v = (k: string) => {
        const x = fd.get(k);
        return typeof x === 'string' && x !== '' ? x : null;
      };
      fd.set('payload', JSON.stringify({
        batchId: props.batchId, expectedVersion: props.version, columns, templateName: v('templateName') ?? undefined,
        options: { asOfDate: v('asOfDate'), defaultBranchCode: v('defaultBranchCode'), defaultConcernCode: v('defaultConcernCode'), defaultLoanType: v('defaultLoanType') },
      }));
    },
  });
  useEffect(() => {
    if (state.status === 'ok') router.refresh();
  }, [state, router]);

  const setField = (sheet: string, header: string, field: ImportTargetField | null) =>
    setCells((c) => ({ ...c, [sheet]: { ...c[sheet], [header]: { field, source: c[sheet]![header]!.source, reason: c[sheet]![header]!.reason } } }));

  const askAi = () => {
    startAi(async () => {
      const fd = new FormData();
      fd.set('batchId', props.batchId);
      const r = await suggestWithAiAction(IDLE as ActionState<MappingSuggestion[]>, fd);
      if (r.status !== 'ok') {
        setAiMessage({ tone: 'danger', text: r.status === 'error' ? r.message : '' });
        return;
      }
      setCells((c) => {
        const next = structuredClone(c);
        for (const s of r.data ?? []) {
          const cell = next[s.sheet]?.[s.header];
          if (cell && cell.field === null && s.field) {
            next[s.sheet]![s.header] = { field: s.field, source: 'AI', reason: s.reason };
          }
        }
        return next;
      });
      setAiMessage({ tone: 'ok', text: t('mapping.aiDone', { count: (r.data ?? []).filter((s) => s.field).length }) });
    });
  };

  const label = (f: ImportTargetField) => (t.has(`fields.${f}`) ? t(`fields.${f}`) : f);
  const fieldOptions = [...props.fields].sort((a, b) => label(a).localeCompare(label(b)));

  return (
    <form method="post" onSubmit={onSubmit} className="space-y-6">
      <p className="text-sm text-muted">{t('mapping.intro')}</p>
      {props.aiOn ? (
        <div className="space-y-2">
          <Button variant="secondary" onClick={askAi} disabled={aiPending} aria-busy={aiPending}>{aiPending ? t('mapping.askingAi') : t('mapping.askAi')}</Button>
          {aiMessage && <Alert tone={aiMessage.tone}>{aiMessage.text}</Alert>}
        </div>
      ) : (
        <p className="text-sm text-muted">{t('mapping.aiOff')}</p>
      )}
      {props.sheets.map((s) => (
        <fieldset key={s.sheet} className="space-y-3 rounded-lg border border-line p-3">
          <legend className="px-1">
            <label className="flex min-h-11 items-center gap-2 font-medium">
              <input type="checkbox" checked={included[s.sheet] ?? false} onChange={(e) => setIncluded((x) => ({ ...x, [s.sheet]: e.target.checked }))} />
              {t('mapping.includeSheet', { sheet: s.sheet })}
              <span className="text-sm font-normal text-muted">({t('mapping.sheetRows', { count: s.dataRowCount })})</span>
            </label>
          </legend>
          {included[s.sheet] && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-cards>
                <thead className="bg-sunken text-left text-xs uppercase text-muted">
                  <tr><th className="px-3 py-2">{t('mapping.column')}</th><th className="px-3 py-2">{t('mapping.samples')}</th><th className="px-3 py-2">{t('mapping.field')}</th></tr>
                </thead>
                <tbody>
                  {s.headers.map((h) => {
                    const c = cells[s.sheet]![h]!;
                    const samples = props.samples[s.sheet]?.[h] ?? [];
                    return (
                      <tr key={h} className="border-t border-line align-top">
                        <td data-label={t('mapping.column')} className="px-3 py-2 font-medium break-words">{h}</td>
                        <td data-label={t('mapping.samples')} className="px-3 py-2 font-mono text-xs text-muted break-all">{samples.join(' · ') || '—'}</td>
                        <td data-label={t('mapping.field')} className="px-3 py-2">
                          <div className="w-full space-y-1 sm:min-w-56">
                            <Select
                              aria-label={t('mapping.fieldFor', { header: h, sheet: s.sheet })}
                              value={c.field ?? ''}
                              onChange={(e) => setField(s.sheet, h, (e.target.value || null) as ImportTargetField | null)}
                            >
                              <option value="">{t('mapping.doNotImport')}</option>
                              {fieldOptions.map((f) => <option key={f} value={f}>{label(f)}</option>)}
                            </Select>
                            <div className="flex flex-wrap items-center gap-2 text-left">
                              <Badge tone={TONE[c.source]}>{t(`mapping.source.${c.source}`)}</Badge>
                              {c.reason && <span className="text-xs text-muted">{c.reason}</span>}
                            </div>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </fieldset>
      ))}
      <fieldset className="space-y-4">
        <legend className="font-serif text-lg">{t('mapping.options')}</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('mapping.asOfDate')} htmlFor="map-asof" hint={t('mapping.asOfHint')}>
            <Input id="map-asof" name="asOfDate" type="date" defaultValue={opts?.asOfDate ?? ''} />
          </Field>
          {/* Minor 8: never preselected — required when no column gives the branch (the server checks too). */}
          <Field
            label={t('mapping.defaultBranch')} htmlFor="map-branch" hint={t('mapping.defaultBranchHint')}
            error={state.status === 'error' ? state.fieldErrors?.defaultBranchCode : undefined}
          >
            <Select id="map-branch" name="defaultBranchCode" defaultValue={opts?.defaultBranchCode ?? ''}>
              <option value="">{t('mapping.defaultBranchChoose')}</option>
              {props.branches.map((b) => <option key={b.code} value={b.code}>{b.code} — {b.name}</option>)}
            </Select>
          </Field>
          <Field label={t('mapping.defaultConcern')} htmlFor="map-concern" hint={t('mapping.defaultConcernHint')}>
            <Select id="map-concern" name="defaultConcernCode" defaultValue={opts?.defaultConcernCode ?? ''}>
              <option value="">{t('mapping.defaultConcernNone')}</option>
              {props.concerns.map((c) => <option key={c.code} value={c.code}>{c.code}</option>)}
            </Select>
          </Field>
          <Field label={t('mapping.defaultLoanType')} htmlFor="map-type">
            <Select id="map-type" name="defaultLoanType" defaultValue={opts?.defaultLoanType ?? ''}>
              <option value="">{t('mapping.defaultLoanTypeNone')}</option>
              {LOAN_TYPES.map((x) => <option key={x} value={x}>{tl(x)}</option>)}
            </Select>
          </Field>
          <Field label={t('mapping.templateName')} htmlFor="map-template" hint={t('mapping.templateHint')}>
            <Input id="map-template" name="templateName" maxLength={80} />
          </Field>
        </div>
      </fieldset>
      {(clientError || state.status === 'error') && <Alert tone="danger">{clientError ?? (state.status === 'error' ? state.message : '')}</Alert>}
      {state.status === 'ok' && state.message && <Alert tone="ok">{state.message}</Alert>}
      <SubmitButton pending={pending}>{t('mapping.submit')}</SubmitButton>
    </form>
  );
}
