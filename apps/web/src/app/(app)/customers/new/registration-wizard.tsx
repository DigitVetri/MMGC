'use client';
import { useCallback, useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { DuplicateCandidate } from '@mmgc/customers';
import {
  CUSTOMER_LANGUAGES, GENDERS, NAME_MATCH_THRESHOLD, maskAadhaar, maskAccount, maskPan, type MobileMatchResult,
} from '@mmgc/domain';
import { Alert, Badge, Button, Field, Input, Select, Textarea, buttonClass } from '@mmgc/ui';
import { nextWithCustomer } from '@/lib/safe-next';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { browserStorages, ensureClientPiiOwner } from '../client-pii';
import { formatDateIN } from '../format';
import { checkMobileAction, findDuplicatesAction, readAadhaarQrAction, registerCustomerAction, type RegisterResult } from './actions';
import {
  AadhaarCameraScanner, uploadRegistrationDocuments, type CapturedDocument, type RegistrationDocumentType, type UploadOutcome,
} from './integrations';
import {
  WIZARD_STEPS, clearDraft, emptyWizard, loadDraft, nameMatchScore, qrDetailMismatches, saveDraft, stepErrors, toDedupeInput, toRegisterPayload,
  type WizardData, type WizardStep,
} from './wizard-model';

const storage = () => browserStorages().local;
/** Candidates listed on screen; the override still covers every one returned. */
const SHOW_CANDIDATES = 20;
const idsKey = (c: DuplicateCandidate[] | null) => (c ?? []).map((x) => x.customerId).sort().join(',');

export interface BranchOption { id: string; name: string }

/**
 * Registration wizard (spec §2.1): Aadhaar → details + mobile check → PAN / bank → duplicate check → review & save.
 * Phone-first single column; a draft autosaves to this browser (no full Aadhaar / PAN / account numbers) and is
 * cleared on save.
 */
export function RegistrationWizard({
  staffId, branches, defaultBranchId, maxPhones = 5, defaultLanguage = 'ta', next: continueNext = null,
}: {
  staffId: string; branches: BranchOption[] | null; defaultBranchId: string;
  /** 3a: where the person came from (e.g. the gold-loan journey) — the done screen continues there with the new customer. */
  next?: string | null;
  /** MD settings: numbers per customer (customers.limits.phonesPerCustomer) and the default language. */
  maxPhones?: number; defaultLanguage?: WizardData['preferredLanguage'];
}) {
  const t = useTranslations('registration');
  const [data, setData] = useState<WizardData>(() => ({ ...emptyWizard(defaultLanguage), branchId: branches ? defaultBranchId : '' }));
  const [stepIndex, setStepIndex] = useState(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [restoredAt, setRestoredAt] = useState<number | null>(null);
  const [qrText, setQrText] = useState('');
  const [qrInput, setQrInput] = useState('');
  const [qrError, setQrError] = useState<string | null>(null);
  const [mobileChecks, setMobileChecks] = useState<Record<string, MobileMatchResult>>({});
  const [candidates, setCandidates] = useState<DuplicateCandidate[] | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [newDuplicates, setNewDuplicates] = useState(false);
  const [checkingDups, setCheckingDups] = useState(false);
  const candidatesRef = useRef<DuplicateCandidate[] | null>(null);
  useEffect(() => { candidatesRef.current = candidates; }, [candidates]);
  const [docs, setDocs] = useState<CapturedDocument[]>([]);
  const [upload, setUpload] = useState<UploadOutcome | null>(null);
  const [busy, startBusy] = useTransition();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);
  const step: WizardStep = WIZARD_STEPS[stepIndex]!;

  const { state: saveState, pending: saving, onSubmit: onSave } = useFormAction(
    registerCustomerAction,
    IDLE as ActionState<RegisterResult>,
    {
      prepare: (fd) => {
        fd.set('payload', JSON.stringify(toRegisterPayload(data, (candidates ?? []).map((c) => c.customerId))));
        if (data.qr && qrText) fd.set('qrText', qrText);
      },
    },
  );
  const saved = useMemo(
    () => (saveState.status === 'ok' && saveState.data?.cid ? { customerId: saveState.data.customerId, cid: saveState.data.cid } : null),
    [saveState],
  );

  // A possible duplicate appeared after step 4: show the new list and ask again (the earlier tick no longer counts).
  useEffect(() => {
    if (saveState.status !== 'ok' || !saveState.data?.duplicates) return;
    setData((d) => ({ ...d, override: { ...d.override, confirmed: false } }));
    setStepIndex(WIZARD_STEPS.indexOf('duplicates'));
    lookupDuplicates();
    setNewDuplicates(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- react to a new save result only
  }, [saveState]);

  // Restore a draft once (after hydration, so server and client render the same first). A different staff member on
  // this device first clears the previous person's drafts and search.
  useEffect(() => {
    const { local, session } = browserStorages();
    ensureClientPiiOwner(local, session, staffId);
    const d = loadDraft(local, staffId, { keepBranch: branches !== null });
    if (d) {
      // The QR text is never in the draft, so a restored QR result is dropped (scan again, or continue manually).
      const branchOk = branches?.some((b) => b.id === d.data.branchId);
      setData({ ...d.data, qr: null, manual: d.data.manual || d.data.qr !== null, branchId: branches ? (branchOk ? d.data.branchId : defaultBranchId) : '' });
      setRestoredAt(d.savedAt);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once on mount
  }, []);
  useEffect(() => {
    if (firstRender.current) { firstRender.current = false; return; }
    if (!saved) saveDraft(storage(), staffId, data);
  }, [data, saved, staffId]);
  useEffect(() => {
    if (!saved) return;
    clearDraft(storage(), staffId);
    if (docs.length) void uploadRegistrationDocuments(saved.customerId, docs).then(setUpload);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per save
  }, [saved]);
  useEffect(() => { headingRef.current?.focus(); }, [stepIndex, saved]);

  const set = useCallback(<K extends keyof WizardData>(k: K, v: WizardData[K]) => setData((d) => ({ ...d, [k]: v })), []);
  const err = (k: string) => (errors[k] ? t(`errors.${errors[k]}`) : undefined);

  const onQrText = (text: string) => {
    const v = text.trim();
    if (!v) return;
    startBusy(async () => {
      const r = await readAadhaarQrAction(v);
      startBusy(() => {
        if (r.status !== 'ok' || !r.data) { setQrError(r.status === 'error' ? r.message : t('qrErrors.UNAVAILABLE')); return; }
        if (!r.data.ok) { setQrError(t(`qrErrors.${r.data.reason}`)); return; }
        const q = r.data.summary;
        setQrText(v);
        setQrError(null);
        setMobileChecks({});
        setData((d) => ({
          ...d, qr: q, manual: false, aadhaarInput: '', fullName: q.name || d.fullName, dob: q.dob ?? d.dob, gender: q.gender ?? d.gender,
          careOf: q.careOf || d.careOf, address: q.address || d.address, pincode: q.pincode || d.pincode,
        }));
        setErrors({});
      });
    });
  };
  const clearQr = () => { setQrText(''); setQrInput(''); set('qr', null); setMobileChecks({}); };

  const checkMobile = (phone: string) => {
    startBusy(async () => {
      const r = await checkMobileAction(qrText, phone);
      startBusy(() => {
        if (r.status === 'ok' && r.data) setMobileChecks((m) => ({ ...m, [phone]: r.data!.result }));
      });
    });
  };

  const lookupDuplicates = () => {
    setNewDuplicates(false);
    setLookupError(null);
    setCheckingDups(true);
    startBusy(async () => {
      const r = await findDuplicatesAction(toDedupeInput(data));
      startBusy(() => {
        setCheckingDups(false);
        if (r.status === 'ok' && r.data) {
          const found = r.data.candidates;
          // A changed set of possible duplicates must be checked (and confirmed) again.
          if (idsKey(candidatesRef.current) !== idsKey(found)) setData((d) => ({ ...d, override: { ...d.override, confirmed: false } }));
          setCandidates(found);
        } else setLookupError(r.status === 'error' ? r.message : t('errors.lookupFailed'));
      });
    });
  };

  const goTo = (i: number) => {
    setErrors({});
    setStepIndex(i);
    if (WIZARD_STEPS[i] === 'duplicates') lookupDuplicates();
  };
  const next = () => {
    const e = stepErrors(step, data, candidates?.length ?? 0);
    if (step === 'duplicates' && (checkingDups || candidates === null)) return;
    setErrors(e);
    if (Object.keys(e).length) {
      const first = Object.keys(e)[0]!;
      requestAnimationFrame(() => document.getElementById(`f-${first}`)?.focus());
      return;
    }
    goTo(stepIndex + 1);
  };
  const back = () => goTo(stepIndex - 1);
  const discardDraft = () => {
    clearDraft(storage(), staffId);
    setData({ ...emptyWizard(defaultLanguage), branchId: branches ? defaultBranchId : '' });
    setRestoredAt(null);
    clearQr();
    setDocs([]);
    setStepIndex(0);
  };

  if (saved) {
    return (
      <section aria-labelledby="reg-done" className="mx-auto max-w-2xl space-y-4">
        <h2 id="reg-done" ref={headingRef} tabIndex={-1} className="font-serif text-xl outline-none">{t('done.title', { cid: saved.cid })}</h2>
        <Alert tone="ok">{t('done.body', { name: data.fullName, cid: saved.cid })}</Alert>
        {docs.length > 0 && (
          <Alert tone={upload?.available && upload.failed === 0 ? 'ok' : 'warn'}>
            {!upload ? t('done.uploading') : upload.available && upload.failed === 0 ? t('done.uploaded', { count: upload.uploaded }) : t('done.uploadLater')}
          </Alert>
        )}
        <div className="flex flex-wrap gap-2">
          {nextWithCustomer(continueNext, saved.customerId) && (
            <Link className={buttonClass()} href={nextWithCustomer(continueNext, saved.customerId)!}>{t('done.continue')}</Link>
          )}
          <Link className={buttonClass(nextWithCustomer(continueNext, saved.customerId) ? 'secondary' : 'primary')} href={`/customers?open=${saved.cid}`}>{t('done.open')}</Link>
          <a className={buttonClass('secondary')} href="/customers/new">{t('done.another')}</a>
        </div>
      </section>
    );
  }

  const stepLabel = (s: WizardStep) => t(`steps.${s}`);
  const qrChanged = data.qr ? qrDetailMismatches(data.qr, { fullName: data.fullName, address: data.address, pincode: data.pincode, careOf: data.careOf }) : [];
  const referenceName = data.qr?.name || data.fullName;
  const saveFe = saveState.status === 'error' ? saveState.fieldErrors ?? {} : {};

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      {restoredAt && (
        <Alert tone="info">
          <span>{t('draft.restored')}</span>{' '}
          <button type="button" className="inline-flex min-h-11 items-center underline sm:min-h-0" onClick={discardDraft}>{t('draft.discard')}</button>
        </Alert>
      )}
      <nav aria-label={t('steps.label')}>
        <ol className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
          {WIZARD_STEPS.map((s, i) => (
            <li key={s} aria-current={i === stepIndex ? 'step' : undefined} className={i === stepIndex ? 'font-semibold text-ink' : 'text-muted'}>
              {i + 1}. {stepLabel(s)}
            </li>
          ))}
        </ol>
      </nav>

      <section aria-labelledby="reg-step" className="space-y-4">
        <h2 id="reg-step" ref={headingRef} tabIndex={-1} className="font-serif text-xl outline-none">
          {t('steps.heading', { n: stepIndex + 1, total: WIZARD_STEPS.length, label: stepLabel(step) })}
        </h2>

        {step === 'aadhaar' && (
          <div className="space-y-4">
            <p className="text-sm text-muted">{t('aadhaar.intro')}</p>
            <AadhaarCameraScanner onQrText={onQrText} onScanFailed={() => { set('manual', true); setErrors({}); }} />
            {data.qr ? (
              <div className="space-y-3">
                <Alert tone={data.qr.status === 'VERIFIED' ? 'ok' : 'warn'}>
                  {data.qr.status === 'VERIFIED' ? t('aadhaar.verified') : t('aadhaar.notVerified')}
                </Alert>
                <dl className="grid gap-3 text-sm sm:grid-cols-2">
                  <Summary label={t('fields.fullName')} value={data.qr.name} />
                  <Summary label={t('fields.aadhaar')} value={maskAadhaar(data.qr.aadhaarLast4)} />
                  <Summary label={t('fields.dob')} value={data.qr.dob ? formatDateIN(data.qr.dob) : data.qr.yearOfBirth ? String(data.qr.yearOfBirth) : ''} />
                  <Summary label={t('fields.address')} value={data.qr.address} />
                </dl>
                <Button variant="secondary" onClick={clearQr}>{t('aadhaar.scanAgain')}</Button>
              </div>
            ) : (
              <div className="space-y-3">
                <Field label={t('aadhaar.qrTextLabel')} htmlFor="f-qrText" hint={t('aadhaar.qrTextHint')}>
                  <Textarea id="f-qrText" value={qrInput} onChange={(e) => setQrInput(e.target.value)} autoComplete="off" spellCheck={false} className="min-h-16" />
                </Field>
                <Button variant="secondary" onClick={() => onQrText(qrInput)} disabled={busy || qrInput.trim() === ''} aria-busy={busy}>{t('aadhaar.readQr')}</Button>
                {qrError && <Alert tone="warn">{qrError}</Alert>}
                <div className="border-t border-line pt-3">
                  {!data.manual ? (
                    <Button variant="secondary" onClick={() => { set('manual', true); setErrors({}); }}>{t('aadhaar.enterManually')}</Button>
                  ) : (
                    <Field label={t('fields.aadhaarInput')} htmlFor="f-aadhaarInput" hint={t('aadhaar.inputHint')} error={err('aadhaarInput')}>
                      <Input id="f-aadhaarInput" inputMode="numeric" autoComplete="off" value={data.aadhaarInput} onChange={(e) => set('aadhaarInput', e.target.value)} maxLength={14} />
                    </Field>
                  )}
                </div>
                {errors.aadhaar && <Alert tone="danger">{t(`errors.${errors.aadhaar}`)}</Alert>}
              </div>
            )}
          </div>
        )}

        {step === 'details' && (
          <div className="space-y-4">
            {data.qr && <p id="f-fromQr" className="text-sm text-muted">{t('aadhaar.fromQrNote')}</p>}
            {data.qr?.status === 'VERIFIED' && qrChanged.length > 0 && (
              <Alert tone="warn">{t('aadhaar.changedFromQr', { fields: qrChanged.map((f) => t(`fields.${f}`)).join(', ') })}</Alert>
            )}
            {branches && (
              <Field label={t('fields.branch')} htmlFor="f-branchId">
                <Select id="f-branchId" value={data.branchId} onChange={(e) => set('branchId', e.target.value)}>
                  {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </Select>
              </Field>
            )}
            <Field label={t('fields.fullName')} htmlFor="f-fullName" error={err('fullName')}>
              <Input id="f-fullName" autoComplete="off" value={data.fullName} onChange={(e) => set('fullName', e.target.value)} required />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('fields.nickname')} htmlFor="f-nickname" hint={t('optional')}>
                <Input id="f-nickname" autoComplete="off" value={data.nickname} onChange={(e) => set('nickname', e.target.value)} />
              </Field>
              <Field label={t('fields.careOf')} htmlFor="f-careOf" hint={t('optional')}>
                <Input id="f-careOf" autoComplete="off" value={data.careOf} onChange={(e) => set('careOf', e.target.value)} />
              </Field>
              <Field label={t('fields.dob')} htmlFor="f-dob" error={err('dob')}>
                <Input id="f-dob" type="date" value={data.dob} onChange={(e) => set('dob', e.target.value)} readOnly={!!data.qr?.dob} aria-describedby={data.qr?.dob ? 'f-fromQr' : undefined} />
              </Field>
              <Field label={t('fields.gender')} htmlFor="f-gender">
                <Select id="f-gender" value={data.gender} onChange={(e) => set('gender', e.target.value as WizardData['gender'])} disabled={!!data.qr?.gender}>
                  <option value="">{t('fields.genderNone')}</option>
                  {GENDERS.map((g) => <option key={g} value={g}>{t(`genders.${g}`)}</option>)}
                </Select>
              </Field>
            </div>
            <Field label={t('fields.address')} htmlFor="f-address" error={err('address')}>
              <Textarea id="f-address" value={data.address} onChange={(e) => set('address', e.target.value)} required />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('fields.pincode')} htmlFor="f-pincode" error={err('pincode')}>
                <Input id="f-pincode" inputMode="numeric" autoComplete="off" maxLength={6} value={data.pincode} onChange={(e) => set('pincode', e.target.value)} />
              </Field>
              <Field label={t('fields.language')} htmlFor="f-language" hint={t('fields.languageHint')}>
                <Select id="f-language" value={data.preferredLanguage} onChange={(e) => set('preferredLanguage', e.target.value as WizardData['preferredLanguage'])}>
                  {CUSTOMER_LANGUAGES.map((l) => <option key={l} value={l}>{t(`languages.${l}`)}</option>)}
                </Select>
              </Field>
            </div>
            <fieldset className="space-y-3">
              <legend className="text-sm font-medium">{t('fields.phones')}</legend>
              {data.phones.map((p, i) => {
                const id = `f-phones.${i}`;
                const check = mobileChecks[p.phone.trim()];
                const updatePhone = (patch: Partial<typeof p>) =>
                  set('phones', data.phones.map((q, j) => (j === i ? { ...q, ...patch } : patch.isPrimary ? { ...q, isPrimary: false } : q)));
                return (
                  <div key={i} className="space-y-2 rounded-lg border border-line p-3">
                    <Field label={t('fields.phoneN', { n: i + 1 })} htmlFor={id} error={err(`phones.${i}`)}>
                      <Input id={id} type="tel" inputMode="tel" autoComplete="off" value={p.phone} onChange={(e) => updatePhone({ phone: e.target.value })} />
                    </Field>
                    <div className="flex flex-wrap items-center gap-x-4">
                      <label className="flex min-h-11 items-center gap-2 text-sm">
                        <input type="radio" name="primaryPhone" checked={p.isPrimary} onChange={() => updatePhone({ isPrimary: true })} className="size-4" />
                        {t('fields.primary')}
                      </label>
                      <label className="flex min-h-11 items-center gap-2 text-sm">
                        <input type="checkbox" checked={p.whatsapp} onChange={(e) => updatePhone({ whatsapp: e.target.checked })} className="size-4" />
                        {t('fields.whatsapp')}
                      </label>
                      {data.phones.length > 1 && (
                        <Button size="sm" variant="ghost" onClick={() => {
                          const rest = data.phones.filter((_, j) => j !== i);
                          if (p.isPrimary && rest[0]) rest[0] = { ...rest[0], isPrimary: true };
                          set('phones', rest);
                        }} aria-label={t('fields.removePhoneN', { n: i + 1 })}>{t('fields.removePhone')}</Button>
                      )}
                    </div>
                    {data.qr && qrText ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button size="sm" variant="secondary" disabled={busy || p.phone.trim() === ''} onClick={() => checkMobile(p.phone.trim())}
                          aria-label={t('mobile.checkN', { n: i + 1 })}>{t('mobile.check')}</Button>
                        {check && <Badge tone={check === 'MATCH' ? 'ok' : check === 'NO_MATCH' ? 'danger' : 'neutral'}>{t(`mobile.${check}`)}</Badge>}
                      </div>
                    ) : (
                      <p className="text-xs text-muted">{t('mobile.noQr')}</p>
                    )}
                  </div>
                );
              })}
              {errors.phones && <p role="alert" className="text-xs text-danger">{t(`errors.${errors.phones}`)}</p>}
              {data.phones.length < maxPhones && (
                <Button variant="secondary" size="sm" onClick={() => set('phones', [...data.phones, { phone: '', whatsapp: false, isPrimary: false }])}>
                  {t('fields.addPhone')}
                </Button>
              )}
            </fieldset>
          </div>
        )}

        {step === 'kyc' && (
          <div className="space-y-5">
            <p className="text-sm text-muted">{t('kyc.intro')}</p>
            <fieldset className="space-y-4">
              <legend className="font-medium">{t('kyc.panTitle')}</legend>
              <Field label={t('fields.pan')} htmlFor="f-pan" hint={t('kyc.panHint')} error={err('pan')}>
                <Input id="f-pan" autoComplete="off" autoCapitalize="characters" maxLength={10} value={data.pan} onChange={(e) => set('pan', e.target.value.toUpperCase())} />
              </Field>
              <NameMatchField id="f-panName" label={t('fields.panName')} value={data.panName} onChange={(v) => set('panName', v)} reference={referenceName} />
              <DocumentInput id="f-panImage" label={t('kyc.panImage')} type="PAN" docs={docs} setDocs={setDocs} />
            </fieldset>
            <fieldset className="space-y-4">
              <legend className="font-medium">{t('kyc.bankTitle')}</legend>
              <NameMatchField id="f-accountHolder" label={t('fields.accountHolder')} value={data.accountHolder} onChange={(v) => set('accountHolder', v)} reference={referenceName} />
              <Field label={t('fields.accountNumber')} htmlFor="f-accountNumber" error={err('accountNumber')}>
                <Input id="f-accountNumber" inputMode="numeric" autoComplete="off" maxLength={22} value={data.accountNumber} onChange={(e) => set('accountNumber', e.target.value)} />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t('fields.ifsc')} htmlFor="f-ifsc" hint={t('kyc.ifscHint')} error={err('ifsc')}>
                  <Input id="f-ifsc" autoComplete="off" autoCapitalize="characters" maxLength={11} value={data.ifsc} onChange={(e) => set('ifsc', e.target.value.toUpperCase())} />
                </Field>
                <Field label={t('fields.bankName')} htmlFor="f-bankName" hint={t('optional')}>
                  <Input id="f-bankName" autoComplete="off" value={data.bankName} onChange={(e) => set('bankName', e.target.value)} />
                </Field>
              </div>
              <DocumentInput id="f-bankImage" label={t('kyc.bankImage')} type="PASSBOOK" docs={docs} setDocs={setDocs} allowCheque />
            </fieldset>
          </div>
        )}

        {step === 'duplicates' && (
          <div className="space-y-4" aria-busy={checkingDups}>
            {lookupError ? (
              <div className="space-y-2">
                <Alert tone="danger">{lookupError}</Alert>
                <Button variant="secondary" onClick={lookupDuplicates}>{t('dup.retry')}</Button>
              </div>
            ) : checkingDups || candidates === null ? (
              <p className="text-sm text-muted" role="status">{t('dup.checking')}</p>
            ) : candidates.length === 0 ? (
              <Alert tone="ok">{t('dup.none')}</Alert>
            ) : (
              <>
                {newDuplicates && <Alert tone="danger">{t('dup.newSinceCheck')}</Alert>}
                <Alert tone="warn">{t('dup.found', { count: candidates.length })}</Alert>
                <ul className="divide-y divide-line rounded-lg border border-line">
                  {candidates.slice(0, SHOW_CANDIDATES).map((c) => (
                    <li key={c.customerId} className="space-y-1 px-3 py-2 text-sm">
                      <p><span className="font-medium">{c.fullName}</span> <span className="tabular-nums text-muted">· {c.cid}</span></p>
                      <p className="flex flex-wrap gap-1">
                        {c.reasons.map((r) => <Badge key={r} tone="warn">{t(`dup.reasons.${r}`)}</Badge>)}
                        <Badge tone="neutral">{t('dup.nameScore', { score: Math.round(c.nameScore * 100) })}</Badge>
                        {!c.sameBranch && <Badge tone="neutral">{t('dup.otherBranch')}</Badge>}
                      </p>
                    </li>
                  ))}
                </ul>
                {candidates.length > SHOW_CANDIDATES && <p className="text-sm text-muted">{t('dup.more', { count: candidates.length - SHOW_CANDIDATES })}</p>}
                <label className="flex min-h-11 items-center gap-2 text-sm">
                  <input id="f-override" type="checkbox" checked={data.override.confirmed} className="size-4"
                    onChange={(e) => set('override', { ...data.override, confirmed: e.target.checked })} aria-describedby={errors.override ? 'f-override-error' : undefined} />
                  {t('dup.confirm')}
                </label>
                {errors.override && <p id="f-override-error" role="alert" className="text-xs text-danger">{t(`errors.${errors.override}`)}</p>}
                {data.override.confirmed && (
                  <Field label={t('dup.reason')} htmlFor="f-overrideReason" hint={t('dup.reasonHint')} error={err('overrideReason')}>
                    <Textarea id="f-overrideReason" value={data.override.reason} maxLength={300} onChange={(e) => set('override', { ...data.override, reason: e.target.value })} />
                  </Field>
                )}
              </>
            )}
          </div>
        )}

        {step === 'review' && (
          <form method="post" onSubmit={onSave} className="space-y-4">
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <Summary label={t('fields.fullName')} value={data.fullName} />
              <Summary label={t('fields.aadhaar')} value={reviewAadhaar(data, qrChanged.length > 0, t)} />
              <Summary label={t('fields.dob')} value={formatDateIN(data.dob)} />
              <Summary label={t('fields.gender')} value={data.gender ? t(`genders.${data.gender}`) : ''} />
              <Summary label={t('fields.address')} value={[data.address, data.pincode].filter(Boolean).join(' – ')} />
              <Summary label={t('fields.phones')} value={data.phones.filter((p) => p.phone.trim()).map((p) => p.phone.trim()).join(', ')} />
              <Summary label={t('fields.pan')} value={data.pan.trim() ? maskPan(data.pan) : ''} />
              <Summary label={t('fields.accountNumber')} value={data.accountNumber.trim() ? `${maskAccount(data.accountNumber)} · ${data.ifsc}` : ''} />
              <Summary label={t('fields.language')} value={t(`languages.${data.preferredLanguage}`)} />
              <Summary label={t('review.documents')} value={docs.length ? t('review.documentCount', { count: docs.length }) : ''} />
            </dl>
            <label className="flex min-h-11 items-start gap-2 text-sm">
              <input type="checkbox" checked={data.marketingOptIn} onChange={(e) => set('marketingOptIn', e.target.checked)} className="mt-0.5 size-4" aria-describedby="f-marketing-hint" />
              <span>{t('review.marketingOptIn')}</span>
            </label>
            <p id="f-marketing-hint" className="-mt-3 text-xs text-muted">{t('review.marketingOptInHint')}</p>
            {data.override.confirmed && (candidates?.length ?? 0) > 0 && <Alert tone="warn">{t('review.override', { reason: data.override.reason })}</Alert>}
            {saveState.status === 'error' && (
              <Alert tone="danger">
                <p>{saveState.message}</p>
                {Object.values(saveFe).length > 0 && <ul className="mt-1 list-disc pl-5">{Object.values(saveFe).map((m) => <li key={m}>{m}</li>)}</ul>}
              </Alert>
            )}
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={back} disabled={saving}>{t('nav.back')}</Button>
              <SubmitButton pending={saving} pendingText={t('review.saving')}>{t('review.save')}</SubmitButton>
            </div>
          </form>
        )}

        {step !== 'review' && (
          <div className="flex flex-wrap gap-2 border-t border-line pt-4">
            {stepIndex > 0 && <Button variant="secondary" onClick={back}>{t('nav.back')}</Button>}
            <Button onClick={next} disabled={busy || (step === 'duplicates' && (checkingDups || candidates === null) && !lookupError)}>{t('nav.continue')}</Button>
          </div>
        )}
      </section>
    </div>
  );
}

function reviewAadhaar(d: WizardData, changedFromQr: boolean, t: ReturnType<typeof useTranslations<'registration'>>): string {
  if (d.qr) return `${maskAadhaar(d.qr.aadhaarLast4)} · ${t(d.qr.status === 'VERIFIED' && !changedFromQr ? 'aadhaar.verifiedShort' : 'aadhaar.notVerifiedShort')}`;
  const v = d.aadhaarInput.replace(/[\s-]+/g, '');
  return v ? `${maskAadhaar(v)} · ${t('aadhaar.manualShort')}` : t('aadhaar.manualShort');
}

function Summary({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide text-muted">{label}</dt>
      <dd className="text-ink">{value || '—'}</dd>
    </div>
  );
}

function NameMatchField({ id, label, value, onChange, reference }: { id: string; label: string; value: string; onChange: (v: string) => void; reference: string }) {
  const t = useTranslations('registration');
  const score = nameMatchScore(reference, value);
  return (
    <div className="space-y-1.5">
      <Field label={label} htmlFor={id} hint={t('kyc.nameMatchHint')}>
        <Input id={id} autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} />
      </Field>
      {score !== null && (
        <p className="text-sm" role="status">
          <Badge tone={score >= NAME_MATCH_THRESHOLD ? 'ok' : 'warn'}>{t('kyc.nameMatch', { score: Math.round(score * 100) })}</Badge>{' '}
          <span className="text-muted">{score >= NAME_MATCH_THRESHOLD ? t('kyc.nameMatchOk') : t('kyc.nameMatchLow')}</span>
        </p>
      )}
    </div>
  );
}

function DocumentInput({
  id, label, type, docs, setDocs, allowCheque,
}: { id: string; label: string; type: RegistrationDocumentType; docs: CapturedDocument[]; setDocs: (d: CapturedDocument[]) => void; allowCheque?: boolean }) {
  const t = useTranslations('registration');
  const group: RegistrationDocumentType[] = allowCheque ? ['PASSBOOK', 'CHEQUE'] : [type];
  const current = docs.find((d) => group.includes(d.type));
  const [kind, setKind] = useState<RegistrationDocumentType>(current?.type ?? type);
  const replace = (file: File | null, k: RegistrationDocumentType) =>
    setDocs([...docs.filter((d) => !group.includes(d.type)), ...(file ? [{ type: k, file }] : [])]);
  return (
    <div className="space-y-2">
      {allowCheque && (
        <Field label={t('kyc.bankDocType')} htmlFor={`${id}-type`}>
          <Select id={`${id}-type`} value={kind} onChange={(e) => {
            const k = e.target.value as RegistrationDocumentType;
            setKind(k);
            if (current) replace(current.file, k);
          }}>
            <option value="PASSBOOK">{t('kyc.passbook')}</option>
            <option value="CHEQUE">{t('kyc.cheque')}</option>
          </Select>
        </Field>
      )}
      <Field label={label} htmlFor={id} hint={current ? t('kyc.imageChosen', { name: current.file.name }) : t('kyc.imageHint')}>
        <input id={id} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" capture="environment"
          className="block min-h-11 w-full text-sm file:mr-3 file:min-h-11 file:rounded-lg file:border file:border-line file:bg-surface file:px-3 file:text-ink sm:file:min-h-0 sm:file:py-1.5"
          onChange={(e) => replace(e.target.files?.[0] ?? null, kind)} />
      </Field>
    </div>
  );
}
