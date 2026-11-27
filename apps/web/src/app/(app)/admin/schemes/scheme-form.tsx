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
}

const pct = (bps: number | null | undefined) => (bps == null ? '' : formatBps(bps).replace('%', ''));

export function SchemeForm({ mode, schemeId, nextVersion, loanType: fixedType, config, concerns, purities }: SchemeFormProps) {
  const t = useTranslations('schemes');
  const tl = useTranslations('loanTypes');
  const router = useRouter();
  const [loanType, setLoanType] = useState<LoanType>(fixedType ?? 'GOLD');
  const [method, setMethod] = useState(config?.interestMethod ?? 'MONTHLY');
  const gold = loanType === 'GOLD';

  const s = (fd: FormData, k: string) => String(fd.get(k) ?? '').trim();
  // Builds the config JSON from the typed fields; a bad number throws and is shown as a client error.
  const prepare = (fd: FormData) => {
    const cfg: SchemeConfig = {
      interestMethod: method,
      rateBps: parsePercentToBps(s(fd, 'rate')),
      monthCounting: s(fd, 'monthCounting') as SchemeConfig['monthCounting'],
      partMonth: s(fd, 'partMonth') as SchemeConfig['partMonth'],
      minimumDays: Number.parseInt(s(fd, 'minimumDays') || '0', 10),
      graceDays: Number.parseInt(s(fd, 'graceDays') || '0', 10),
      penalRateBps: parsePercentToBps(s(fd, 'penalRate') || '0'),
      penalBasis: s(fd, 'penalBasis') as SchemeConfig['penalBasis'],
      rounding: s(fd, 'rounding') as SchemeConfig['rounding'],
      tenureMonths: Number.parseInt(s(fd, 'tenureMonths') || '12', 10),
      maxLtvBps: gold ? parsePercentToBps(s(fd, 'maxLtv')) : null,
      ratePerGramPaise: gold
        ? Object.fromEntries(purities.filter((p) => s(fd, `rpg-${p.ppt}`)).map((p) => [String(p.ppt), parseRupees(s(fd, `rpg-${p.ppt}`)).toString()]))
        : {},
      emiMethod: gold ? null : (s(fd, 'emiMethod') as SchemeConfig['emiMethod']),
    };
    fd.set('config', JSON.stringify(cfg));
    fd.set('loanType', loanType);
    if (schemeId) fd.set('schemeId', schemeId);
  };
  const create = useFormAction(createSchemeAction, IDLE as ActionState<{ schemeId: string }>, { prepare });
  const version = useFormAction(addSchemeVersionAction, IDLE as ActionState, { prepare });
  const { state, pending, clientError, onSubmit } = mode === 'create' ? create : version;
  const created = create.state;

  useEffect(() => {
    if (created.status === 'ok' && created.data) router.replace(`/admin/schemes?open=${created.data.schemeId}`, { scroll: false });
  }, [created, router]);

  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  const opt = <T extends string>(values: readonly T[]) => values.map((v) => <option key={v} value={v}>{t(v as string)}</option>);

  return (
    <form method="post" onSubmit={onSubmit} className="space-y-4">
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
        <Field label={t('method')} htmlFor="sc-method">
          <Select id="sc-method" value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
            {INTEREST_METHODS.map((m) => <option key={m} value={m}>{t(`method${m}`)}</option>)}
          </Select>
        </Field>
        <Field label={t('rate')} htmlFor="sc-rate" hint={t(`rateHint${method}`)} error={fe.rateBps}>
          <Input id="sc-rate" name="rate" inputMode="decimal" defaultValue={pct(config?.rateBps)} required />
        </Field>
        <Field label={t('monthCounting')} htmlFor="sc-mc"><Select id="sc-mc" name="monthCounting" defaultValue={config?.monthCounting ?? 'CALENDAR'}>{opt(MONTH_COUNTING)}</Select></Field>
        <Field label={t('partMonth')} htmlFor="sc-pm"><Select id="sc-pm" name="partMonth" defaultValue={config?.partMonth ?? 'ROUND_UP'}>{opt(PART_MONTH)}</Select></Field>
        <Field label={t('minimumDays')} htmlFor="sc-min" error={fe.minimumDays}><Input id="sc-min" name="minimumDays" inputMode="numeric" defaultValue={config?.minimumDays ?? 0} /></Field>
        <Field label={t('graceDays')} htmlFor="sc-grace" error={fe.graceDays}><Input id="sc-grace" name="graceDays" inputMode="numeric" defaultValue={config?.graceDays ?? 0} /></Field>
        <Field label={t('penalRate')} htmlFor="sc-penal"><Input id="sc-penal" name="penalRate" inputMode="decimal" defaultValue={pct(config?.penalRateBps ?? 0)} /></Field>
        <Field label={t('penalBasis')} htmlFor="sc-pb"><Select id="sc-pb" name="penalBasis" defaultValue={config?.penalBasis ?? 'OVERDUE_INTEREST'}>{opt(PENAL_BASIS)}</Select></Field>
        <Field label={t('rounding')} htmlFor="sc-round"><Select id="sc-round" name="rounding" defaultValue={config?.rounding ?? 'RUPEE'}>{opt(ROUNDING_MODES)}</Select></Field>
        <Field label={t('tenureMonths')} htmlFor="sc-tenure"><Input id="sc-tenure" name="tenureMonths" inputMode="numeric" defaultValue={config?.tenureMonths ?? 12} /></Field>
        {gold ? (
          <Field label={t('maxLtvPct')} htmlFor="sc-ltv" error={fe.maxLtvBps}><Input id="sc-ltv" name="maxLtv" inputMode="decimal" defaultValue={pct(config?.maxLtvBps)} /></Field>
        ) : (
          <Field label={t('emiMethod')} htmlFor="sc-emi" error={fe.emiMethod}><Select id="sc-emi" name="emiMethod" defaultValue={config?.emiMethod ?? 'FLAT'}>{opt(EMI_METHODS)}</Select></Field>
        )}
      </div>
      {gold && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t('ratePerGram')}</legend>
          <p className="text-xs text-muted">{t('ratePerGramHint')}</p>
          <div className="grid gap-4 sm:grid-cols-3">
            {purities.map((p) => {
              const v = config?.ratePerGramPaise[String(p.ppt)];
              return (
                <Field key={p.ppt} label={p.label} htmlFor={`rpg-${p.ppt}`}>
                  <Input id={`rpg-${p.ppt}`} name={`rpg-${p.ppt}`} inputMode="decimal" defaultValue={v ? formatINR(BigInt(v), { symbol: false }) : ''} />
                </Field>
              );
            })}
          </div>
          {fe.ratePerGramPaise && <p role="alert" className="text-xs text-danger">{fe.ratePerGramPaise}</p>}
        </fieldset>
      )}
      {(clientError || (state.status === 'error' && !Object.keys(fe).length)) && (
        <Alert tone="danger">{clientError ?? (state.status === 'error' ? state.message : '')}</Alert>
      )}
      {state.status === 'error' && Object.keys(fe).length > 0 && <Alert tone="danger">{state.message}</Alert>}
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
