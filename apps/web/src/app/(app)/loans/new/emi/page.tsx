// Owner: 3b track E. A bike, car or personal loan (EMI) with the vehicle record — ?cid=<CID> picks the customer;
// ?request=<id> (a returned EMI_LOAN) explains what to do.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { DomainError, can, listConcerns } from '@mmgc/platform';
import {
  EMI_LOAN_TYPES, emiLoanChecklist, findJourneyCustomer, insuranceDocumentsOf, journeyDocumentsOnFile, listSchemes, type JourneyCustomer,
} from '@mmgc/lending';
import { todayIST } from '@mmgc/domain';
import { Alert, Field, Input, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { EmiLoanForm, type EmiFormScheme } from './emi-loan-form';

type SP = Promise<{ cid?: string; request?: string }>;

export default async function Page({ searchParams }: { searchParams: SP }) {
  const user = await requireUser({ permission: 'emiLoan.request' });
  const t = await getTranslations('emi');
  const sp = await searchParams;
  const db = getDb();
  let customer: JourneyCustomer | null = null;
  let lookupError: string | null = null;
  if (sp.cid) {
    try {
      customer = await findJourneyCustomer(db, user.actor, sp.cid);
    } catch (e) {
      if (!(e instanceof DomainError)) throw e;
      lookupError = e.message;
    }
  }
  return (
    <div className="space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} actions={<Link href="/loans/new" className={buttonClass('secondary')}>{t('book.back')}</Link>} />
      {sp.request && <Alert tone="warn">{t('book.returned')}</Alert>}
      <form method="get" className="flex flex-wrap items-end gap-3 rounded-xl border border-line bg-surface p-4" aria-label={t('book.customerStep')}>
        <Field label={t('book.cid')} htmlFor="emi-cid" hint={t('book.cidHint')} error={lookupError ?? undefined}>
          <Input id="emi-cid" name="cid" defaultValue={sp.cid ?? ''} autoComplete="off" className="w-48" />
        </Field>
        <button type="submit" className={buttonClass('secondary')}>{t('book.find')}</button>
      </form>
      {customer ? await formFor(user.actor, customer) : null}
    </div>
  );
}

async function formFor(actor: Parameters<typeof insuranceDocumentsOf>[1], customer: JourneyCustomer) {
  const db = getDb();
  const t = await getTranslations('emi');
  const [schemes, concerns, docs, onFile, ...checklists] = await Promise.all([
    listSchemes(db), listConcerns(db, { activeOnly: true }),
    can(actor, 'vehicle.manage') ? insuranceDocumentsOf(db, actor, customer.id) : Promise.resolve([]),
    journeyDocumentsOnFile(db, actor, customer.id).catch(() => []),
    ...EMI_LOAN_TYPES.map((lt) => emiLoanChecklist(db, lt)),
  ]);
  const activeConcerns = new Set(concerns.map((c) => c.id));
  const offered: EmiFormScheme[] = schemes
    .filter((s) => s.loanType !== 'GOLD' && s.active && s.emi && activeConcerns.has(s.concernId))
    .map((s) => ({ id: s.id, code: s.code, name: s.name, concernCode: s.concernCode, loanType: s.loanType as EmiFormScheme['loanType'], version: s.version, config: s.emi! }));
  const notReady = schemes.filter((s) => s.loanType !== 'GOLD' && s.active && s.emiNeeded).map((s) => s.code);
  return (
    <section aria-label={t('book.formTitle')} className="space-y-4 rounded-xl border border-line bg-surface p-4">
      <h2 className="font-semibold">{t('book.formTitle')}</h2>
      <p className="text-sm">
        {customer.fullName} · <Link className="underline" href={`/customers/${encodeURIComponent(customer.cid)}`}>{customer.cid}</Link> · {customer.branchName}
      </p>
      {notReady.length > 0 && <Alert tone="warn">{t('book.schemesNotReady', { codes: notReady.join(', ') })}</Alert>}
      <EmiLoanForm
        customerId={customer.id} customerCid={customer.cid} schemes={offered} today={todayIST()}
        insuranceDocs={docs.map((d) => ({ id: d.id, expiryDate: d.expiryDate }))}
        checklists={{ UNSECURED: checklists[0] ?? null, BIKE: checklists[1] ?? null, CAR: checklists[2] ?? null }}
        documentsOnFile={onFile}
      />
    </section>
  );
}
