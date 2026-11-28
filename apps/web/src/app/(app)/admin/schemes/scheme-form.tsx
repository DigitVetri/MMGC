'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  EMI_METHODS, INTEREST_METHODS, LOAN_TYPES, MONTH_COUNTING, PART_MONTH, PENAL_BASIS, ROUNDING_MODES,
  formatBps, formatINR, parsePercentToBps, parseRupees, type LoanType, type SchemeConfig,
} from '@mmgc/domain';
import { Alert, Field, Input, Select } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { ConfirmButton } from '@/components/confirm-button';
import { addSchemeVersionAction, createSchemeAction, setSchemeActiveAction } from './actions';

export interface SchemeFormProps {
  mode: 'create' | 'version';
  schemeId?: string;
  nextVersion?: number;
  loanType?: LoanType;
  config?: SchemeConfig;
  concerns: { id: string; code: string }[];
  purities: { ppt: number; label: string }[];
  /** Changes when a new version is saved so the fields re-initialise, while the "Saved." message stays. */
  formKey?: string | number;
}

const pct = (bps: number | null | undefined) => (bps == null ? '' : formatBps(bps).replace('%', ''));

export function SchemeForm({ mode, schemeId, nextVersion, loanType: fixedType, config, concerns, purities, formKey }: SchemeFormProps) {
  const t = useTranslations('schemes');
  const tl = useTranslations('loanTypes');
  const router = useRouter();
  const [loanType, setLoanType] = useState<LoanType>(fixedType ?? 'GOLD');
  const [method, setMethod] = useState(config?.interestMethod ?? 'MONTHLY');
  const gold = loanType === 'GOLD';

  // Problems found in the browser, keyed by the same names the server uses so both show next to the field.
  const [localErrors, setLocalErrors] = useState<Record<string, string>>({});
  const s = (fd: FormData, k: string) => String(fd.get(k) ?? '').trim();
  // Builds the config JSON from the typed fields; bad entries are shown next to their field.
  const prepare = (fd: FormData) => {
    const errs: Record<string, string> = {};
    const attempt = <T,>(key: string, field: string, fn: () => T, fallback: T): T => {
      try {
        return fn();
      } catch (e) {
        errs[key] = t('fieldProblem', { field, problem: e instanceof Error ? e.message : String(e) });
        return fallback;
      }
    };
    const whole = (key: string, field: string, name: string, empty: string) => attempt(key, field, () => {
      const v = s(fd, name) || empty;
      if (!/^\d+$/.test(v) || !Number.isSafeInteger(Number(v))) throw new Error(t('wholeNumber', { field }));
      return Number(v);
    }, 0);
    const percent = (key: string, field: string, name: string, empty?: string) => attempt(key, field, () => parsePercentToBps(s(fd, name) || empty || ''), 0);
    const loanPerGramPaise: Record<string, string> = {};
    if (gold) {
      for (const p of purities) {
        const v = s(fd, `lpg-${p.ppt}`);
        if (v) loanPerGramPaise[String(p.ppt)] = attempt(`loanPerGramPaise.${p.ppt}`, p.label, () => parseRupees(v).toString(), '0');
      }
    }
    const cfg: SchemeConfig = {
      interestMethod: method,
      rateBps: percent('rateBps', t('rate'), 'rate'),
      monthCounting: s(fd, 'monthCounting') as SchemeConfig['monthCounting'],
      partMonth: s(fd, 'partMonth') as SchemeConfig['partMonth'],
      minimumDays: whole('minimumDays', t('minimumDays'), 'minimumDays', '0'),
      graceDays: whole('graceDays', t('graceDays'), 'graceDays', '0'),
      penalRateBps: percent('penalRateBps', t('penalRate'), 'penalRate', '0'),
      penalBasis: s(fd, 'penalBasis') as SchemeConfig['penalBasis'],
      rounding: s(fd, 'rounding') as SchemeConfig['rounding'],
      tenureMonths: whole('tenureMonths', t('tenureMonths'), 'tenureMonths', '12'),
      maxLtvBps: gold ? percent('maxLtvBps', t('maxLtvPct'), 'maxLtv') : null,
      loanPerGramPaise,
      emiMethod: gold ? null : (s(fd, 'emiMethod') as SchemeConfig['emiMethod']),
    };
    setLocalErrors(errs);
    if (Object.keys(errs).length) throw new Error(t('fixFields'));
    fd.set('config', JSON.stringify(cfg));
    fd.set('loanType', loanType);
    if (schemeId) fd.set('schemeId', schemeId);
    // The version this editor shows; the server refuses the save if someone else added one meanwhile.
    if (mode === 'version' && nextVersion) fd.set('expectedVersion', String(nextVersion - 1));
  };
  const create = useFormAction(createSchemeAction, IDLE as ActionState<{ schemeId: string }>, { prepare });
  const version = useFormAction(addSchemeVersionAction, IDLE as ActionState, { prepare });
  const { state, pending, clientError, onSubmit } = mode === 'create' ? create : version;
  const created = create.state;

  useEffect(() => {
    if (created.status === 'ok' && created.data) router.replace(`/admin/schemes?open=${created.data.schemeId}`, { scroll: false });
  }, [created, router]);

  // Problems found in the browser replace older server messages while the user is still fixing them.
  const fe: Record<string, string> = clientError ? localErrors : state.status === 'error' ? state.fieldErrors ?? {} : {};
  // Every field that renders its own error; anything else is added to the alert so no message is lost.
  const shown = new Set([
    'interestMethod', 'rateBps', 'monthCounting', 'partMonth', 'minimumDays', 'graceDays', 'penalRateBps', 'penalBasis', 'rounding', 'tenureMonths',
    ...(mode === 'create' ? ['code', 'name', 'concernId'] : []),
    ...(gold ? ['maxLtvBps', 'loanPerGramPaise', ...purities.map((p) => `loanPerGramPaise.${p.ppt}`)] : ['emiMethod']),
  ]);
  const extra = Object.entries(fe).filter(([k]) => !shown.has(k)).map(([, m]) => m);
  const alertText = [clientError ?? (state.status === 'error' ? state.message : ''), ...extra]
    .filter((m, i, a) => m && a.indexOf(m) === i).join(' ');
  const opt = <T extends string>(values: readonly T[]) => values.map((v) => <option key={v} value={v}>{t(v as string)}</option>);

  return (
    <form key={formKey} method="post" onSubmit={onSubmit} className="space-y-4">
      {mode === 'create' && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('code')} htmlFor="sc-code" error={fe.code}><Input id="sc-code" name="code" required /></Field>
          <Field label={t('name')} htmlFor="sc-name" error={fe.name}><Input id="sc-name" name="name" required /></Field>
          <Field label={t('concern')} htmlFor="sc-concern" error={fe.concernId}>
            <Select id="sc-concern" name="concernId">{concerns.map((c) => <option key={c.id} value={c.id}>{c.code}</option>)}</Select>
          </Field>
          <Field label={t('loanType')} htmlFor="sc-type">
            <Select id="sc-type" value={loanType} onChange={(e) => setLoanType(e.target.value as LoanType)}>
              {LOAN_TYPES.map((lt) => <option key={lt} value={lt}>{tl(lt)}</option>)}
            </Select>
          </Field>
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('method')} htmlFor="sc-method" error={fe.interestMethod}>
          <Select id="sc-method" value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
            {INTEREST_METHODS.map((m) => <option key={m} value={m}>{t(`method${m}`)}</option>)}
          </Select>
        </Field>
        <Field label={t('rate')} htmlFor="sc-rate" hint={t(`rateHint${method}`)} error={fe.rateBps}>
          <Input id="sc-rate" name="rate" inputMode="decimal" defaultValue={pct(config?.rateBps)} required />
        </Field>
        <Field label={t('monthCounting')} htmlFor="sc-mc" error={fe.monthCounting}><Select id="sc-mc" name="monthCounting" defaultValue={config?.monthCounting ?? 'CALENDAR'}>{opt(MONTH_COUNTING)}</Select></Field>
        <Field label={t('partMonth')} htmlFor="sc-pm" error={fe.partMonth}><Select id="sc-pm" name="partMonth" defaultValue={config?.partMonth ?? 'ROUND_UP'}>{opt(PART_MONTH)}</Select></Field>
        <Field label={t('minimumDays')} htmlFor="sc-min" error={fe.minimumDays}><Input id="sc-min" name="minimumDays" inputMode="numeric" defaultValue={config?.minimumDays ?? 0} /></Field>
        <Field label={t('graceDays')} htmlFor="sc-grace" error={fe.graceDays}><Input id="sc-grace" name="graceDays" inputMode="numeric" defaultValue={config?.graceDays ?? 0} /></Field>
        <Field label={t('penalRate')} htmlFor="sc-penal" error={fe.penalRateBps}><Input id="sc-penal" name="penalRate" inputMode="decimal" defaultValue={pct(config?.penalRateBps ?? 0)} /></Field>
        <Field label={t('penalBasis')} htmlFor="sc-pb" error={fe.penalBasis}><Select id="sc-pb" name="penalBasis" defaultValue={config?.penalBasis ?? 'OVERDUE_INTEREST'}>{opt(PENAL_BASIS)}</Select></Field>
        <Field label={t('rounding')} htmlFor="sc-round" error={fe.rounding}><Select id="sc-round" name="rounding" defaultValue={config?.rounding ?? 'RUPEE'}>{opt(ROUNDING_MODES)}</Select></Field>
        <Field label={t('tenureMonths')} htmlFor="sc-tenure" error={fe.tenureMonths}><Input id="sc-tenure" name="tenureMonths" inputMode="numeric" defaultValue={config?.tenureMonths ?? 12} /></Field>
        {gold ? (
          <Field label={t('maxLtvPct')} htmlFor="sc-ltv" error={fe.maxLtvBps}><Input id="sc-ltv" name="maxLtv" inputMode="decimal" defaultValue={pct(config?.maxLtvBps)} /></Field>
        ) : (
          <Field label={t('emiMethod')} htmlFor="sc-emi" error={fe.emiMethod}><Select id="sc-emi" name="emiMethod" defaultValue={config?.emiMethod ?? 'FLAT'}>{opt(EMI_METHODS)}</Select></Field>
        )}
      </div>
      {gold && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t('loanPerGram')}</legend>
          <p className="text-xs text-muted">{t('loanPerGramHint')}</p>
          <div className="grid gap-4 sm:grid-cols-3">
            {purities.map((p) => {
              const v = config?.loanPerGramPaise[String(p.ppt)];
              return (
                <Field key={p.ppt} label={p.label} htmlFor={`lpg-${p.ppt}`} error={fe[`loanPerGramPaise.${p.ppt}`]}>
                  <Input id={`lpg-${p.ppt}`} name={`lpg-${p.ppt}`} inputMode="decimal" defaultValue={v ? formatINR(BigInt(v), { symbol: false }) : ''} />
                </Field>
              );
            })}
          </div>
          {fe.loanPerGramPaise && <p role="alert" className="text-xs text-danger">{fe.loanPerGramPaise}</p>}
        </fieldset>
      )}
      {alertText && <Alert tone="danger">{alertText}</Alert>}
      {state.status === 'ok' && state.message && <Alert tone="ok">{state.message}</Alert>}
      <SubmitButton pending={pending}>
        {mode === 'create' ? t('create') : t('newVersion', { next: nextVersion ?? 2 })}
      </SubmitButton>
    </form>
  );
}

export function SchemeActiveForm({ schemeId, active }: { schemeId: string; active: boolean }) {
  const t = useTranslations();
  const { state, pending, onSubmit } = useFormAction(setSchemeActiveAction, IDLE as ActionState);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-2">
      <input type="hidden" name="schemeId" value={schemeId} />
      <input type="hidden" name="active" value={active ? 'false' : 'true'} />
      {active ? (
        <ConfirmButton label={t('schemes.deactivate')} confirmLabel={t('schemes.deactivateConfirm')} cancelLabel={t('common.cancel')} resetKey={schemeId} pending={pending} />
      ) : (
        <SubmitButton variant="secondary" pending={pending}>{t('schemes.activate')}</SubmitButton>
      )}
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
    </form>
  );
}
