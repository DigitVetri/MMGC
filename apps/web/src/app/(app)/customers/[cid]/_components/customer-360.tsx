// Owner: T4. Customer 360 content: header strip + tabs. Used by the full page (/customers/[cid]) and, through
// T2's side panel over the customers list, as the panel body (mode="panel").
import 'server-only';
import { randomBytes } from 'node:crypto';
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import {
  getCustomer, getCustomer360Header, getCustomerOverview, grandTotalOf, groupLoansByType, interestDueOf, listComplaints, listCustomerEvents, listCustomerLoans,
  listCustomerNotes, listNominees, markCustomerMentionsSeen, listReferralPartners, listStaffForCustomer, loanTypeSplit, sumLoanTypeSplit,
  type Customer360Header, type LoanGroupSubtotal,
} from '@mmgc/customers';
import { addDays, formatINR, todayIST } from '@mmgc/domain';
import { listCustomerDocuments, missingRegistrationDocuments, openAadhaarQrReviews } from '@mmgc/kyc';
import { NotFoundError, can, type Actor } from '@mmgc/platform';
import { Alert, Badge, Card, EmptyState, Money, PageHeader, buttonClass, cn } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { documentFileUrl } from '@/server/documents';
import { requireUser, type CurrentUser } from '@/server/session';
import { loanHref, newLoanHref } from '@/lib/loan-links';
import { OpenComplaintForm } from '../../../complaints/complaint-forms';
import { STATUS_TONE } from '../../../complaints/status-tone';
import { parseCustomerKey } from './customer-key';
import { DocumentsSlot } from './documents-slot';
import { GroupedLoansTable, type LoanTotalsView } from './loans-table';
import { NomineesSection } from './nominees-form';
import { NotesPanel } from './notes-panel';
import { ReferralLinkForm } from './referral-link-form';
import { legacyTermEntries } from './legacy-terms';
import { timelineDetail, type TimelineDetail } from './timeline-detail';
import { CustomerDetailsSection } from '../../customer-panel';
import { ClearImportedUnchecked, CloseAadhaarQrReview, VerifyAadhaarQr } from '../../identity-checks';

export const CUSTOMER_360_TABS = ['overview', 'loans', 'documents', 'notes', 'timeline', 'requests', 'gold', 'money'] as const;
export type Customer360Tab = (typeof CUSTOMER_360_TABS)[number];
const LATER_STAGE: Partial<Record<Customer360Tab, number>> = { requests: 3, gold: 3, money: 3 };

export interface Customer360Props {
  /** uuid or CID. */
  idOrCid: string;
  /** Raw `tab` / `before` URL params (validated here). */
  tab?: string;
  before?: string;
  /** 'page': full page with the h1. 'panel': body of T2's SidePanel (the panel shows the title). */
  mode: 'page' | 'panel';
  /** Path the tab links point at: '/customers/CID0187' on the page, '/customers' in the panel. */
  basePath: string;
  /** Other URL params the tab links keep (panel: open, sort …). */
  keepParams?: Record<string, string>;
}

const parseTab = (t: string | undefined): Customer360Tab => (CUSTOMER_360_TABS as readonly string[]).includes(t ?? '') ? (t as Customer360Tab) : 'overview';

export async function Customer360({ idOrCid, tab: rawTab, before: rawBefore, mode, basePath, keepParams = {} }: Customer360Props) {
  const user = await requireUser({ permission: 'customers.view' });
  const t = await getTranslations('customer360');
  const db = getDb();
  let h: Customer360Header;
  try {
    const key = parseCustomerKey(idOrCid);
    if (!key) throw new NotFoundError();
    h = await getCustomer360Header(db, user.actor, key);
  } catch (e) {
    if (!(e instanceof NotFoundError)) throw e;
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        {mode === 'page' && <PageHeader title={t('notFoundTitle')} />}
        <Alert tone="danger">{t('notFoundBody')}</Alert>
        {mode === 'page' && <Link className="text-sm text-accent underline" href="/customers">{t('backToCustomers')}</Link>}
      </div>
    );
  }
  const tab = parseTab(rawTab);
  const href = (params: Record<string, string | null>) => {
    const p = new URLSearchParams(keepParams);
    for (const [k, v] of Object.entries(params)) { if (v === null) p.delete(k); else p.set(k, v); }
    const qs = p.toString();
    return qs ? `${basePath}?${qs}` : basePath;
  };
  const H2 = mode === 'page' ? 'h2' : 'h3';
  const level: 2 | 3 = mode === 'page' ? 2 : 3;

  return (
    <div className={cn('space-y-6', mode === 'page' && 'mx-auto max-w-6xl')}>
      {mode === 'page' && (
        <PageHeader title={h.fullName} subtitle={[h.cid, h.legacySno ? `${t('header.sno')} ${h.legacySno}` : null, h.branchName].filter(Boolean).join(' · ')} />
      )}
      <HeaderStrip h={h} photoUrl={await customerPhotoUrl(db, user, h.id)} />
      <nav aria-label={t('tabs.label')} className="-mx-1 overflow-x-auto">
        <ul className="flex min-w-max gap-1 border-b border-line px-1">
          {CUSTOMER_360_TABS.map((id) => (
            <li key={id}>
              <Link
                href={href({ tab: id === 'overview' ? null : id, before: null })}
                replace={mode === 'panel'}
                scroll={false}
                aria-current={id === tab ? 'page' : undefined}
                className={cn(
                  'inline-flex min-h-11 items-center border-b-2 px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-accent',
                  id === tab ? 'border-navy text-navy' : 'border-transparent text-muted hover:text-ink',
                )}
              >
                {t(`tabs.${id}`)}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <section aria-labelledby="c360-tab-heading" className="space-y-4">
        <H2 id="c360-tab-heading" className="font-serif text-xl text-ink">{t(`tabs.${tab}`)}</H2>
        {tab === 'overview' && <OverviewTab h={h} user={user} level={level} />}
        {tab === 'loans' && <LoansTab h={h} actor={user.actor} level={level} />}
        {tab === 'documents' && (
          <DocumentsSlot
            customerId={h.id} cid={h.cid} headingLevel={level}
            canUpload={can(user.actor, 'documents.upload', { branchId: h.branchId })}
            canVerify={can(user.actor, 'documents.verify', { branchId: h.branchId })}
            canAuditPack={can(user.actor, 'documents.auditPack', { branchId: h.branchId })}
          />
        )}
        {tab === 'notes' && <NotesTab h={h} user={user} level={level} />}
        {tab === 'timeline' && <TimelineTab h={h} actor={user.actor} before={rawBefore} href={href} />}
        {LATER_STAGE[tab] !== undefined && (
          <Card><EmptyState title={t('later.title', { stage: LATER_STAGE[tab]! })} body={t(`later.${tab as 'requests' | 'gold' | 'money'}`)} /></Card>
        )}
      </section>
    </div>
  );
}

/**
 * I9: the customer's current photo (the one from a verified Aadhaar QR, or one uploaded later), as a short-lived private
 * link. A face photo shows no ID number, so every customer reader sees it (C1 restricts only ID-number images).
 */
async function customerPhotoUrl(db: ReturnType<typeof getDb>, user: CurrentUser, customerId: string): Promise<string | null> {
  const photo = (await listCustomerDocuments(db, user.actor, customerId)).find((d) => d.type === 'PHOTO' && d.mime.startsWith('image/'));
  return photo ? documentFileUrl(photo.id, user.actor.staffId, { inline: true }) : null;
}

async function HeaderStrip({ h, photoUrl }: { h: Customer360Header; photoUrl: string | null }) {
  const t = await getTranslations('customer360');
  const dash = t('header.none');
  const item = (label: string, value: React.ReactNode) => (
    <div className="min-w-0">
      <dt className="text-xs uppercase tracking-wide text-muted">{label}</dt>
      <dd className="mt-0.5 text-sm text-ink">{value}</dd>
    </div>
  );
  return (
    <Card className="flex flex-col gap-4 p-4 sm:flex-row sm:items-start">
      {photoUrl && (
        // A plain <img>: the link is private and short-lived; next/image would proxy and cache it.
        <img src={photoUrl} alt={t('header.photoAlt', { name: h.fullName })} className="size-24 shrink-0 rounded-lg border border-line object-cover" />
      )}
      <dl aria-label={t('header.summary')} className="grid flex-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {item(t('header.cid'), <span className="tabular-nums">{h.cid}{h.legacySno ? ` · ${t('header.sno')} ${h.legacySno}` : ''}</span>)}
        {item(t('header.aadhaar'), (
          <span className="flex flex-wrap items-center gap-2">
            <span className="tabular-nums">{h.aadhaarMasked ?? t('header.aadhaarUnknown')}</span>
            <Badge tone={h.aadhaarQrStatus === 'VERIFIED' ? 'ok' : h.aadhaarQrStatus === 'UNVERIFIED' ? 'warn' : 'neutral'}>{t(`qrStatus.${h.aadhaarQrStatus}`)}</Badge>
          </span>
        ))}
        {item(t('header.phones'), h.phones.length === 0 ? t('header.noPhones') : (
          <ul className="space-y-1">
            {h.phones.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-1.5">
                <a href={`tel:+91${p.phone}`} className="inline-flex min-h-11 items-center tabular-nums text-accent underline sm:min-h-0">{p.phone}</a>
                {p.isPrimary && <Badge tone="navy">{t('header.primary')}</Badge>}
                {p.whatsapp && <Badge tone="ok">{t('header.whatsapp')}</Badge>}
                {p.aadhaarMatch === 'MATCH' && <Badge tone="gold">{t('header.aadhaarLinked')}</Badge>}
                {p.aadhaarMatch === 'NO_MATCH' && <Badge tone="danger">{t('header.aadhaarNotLinked')}</Badge>}
              </li>
            ))}
          </ul>
        ))}
        {item(t('header.branch'), h.branchName)}
        {item(t('header.followBy'), h.followBy.join(', ') || dash)}
        {item(t('header.support'), h.support.join(', ') || dash)}
        {item(t('header.language'), (
          <span className="flex flex-wrap items-center gap-2">
            {t(`languages.${h.preferredLanguage}`)}
            {h.source === 'IMPORT' && <Badge tone="neutral">{t('header.imported')}</Badge>}
          </span>
        ))}
        {item(t('header.riskFlags'), h.riskFlags.length === 0 ? t('header.noRiskFlags') : (
          <span className="flex flex-wrap gap-1">{h.riskFlags.map((f) => <Badge key={f} tone="danger">{t(`riskFlags.${f}`)}</Badge>)}</span>
        ))}
      </dl>
    </Card>
  );
}

async function OverviewTab({ h, user, level }: { h: Customer360Header; user: CurrentUser; level: 2 | 3 }) {
  const t = await getTranslations('customer360');
  const tr = await getTranslations('relationships.complaints');
  const format = await getFormatter();
  const db = getDb();
  const actor = user.actor;
  const canEdit = can(actor, 'customers.edit', { branchId: h.branchId });
  const canReview = can(actor, 'customers.review', { branchId: h.branchId });
  const canComplaints = can(actor, 'complaints.manage', { branchId: h.branchId });
  const seesLoans = can(actor, 'loans.view', { branchId: h.branchId });
  const [o, detail, nominees, partners, complaints, owners, qrReviews] = await Promise.all([
    // Missing documents by the documents tab's own rule (T3), so the tile and the tab never disagree.
    getCustomerOverview(db, actor, h.id, { missingDocuments: (id) => missingRegistrationDocuments(db, actor, id) }),
    getCustomer(db, actor, h.id),
    listNominees(db, actor, h.id),
    canEdit ? listReferralPartners(db, actor) : Promise.resolve([]),
    canComplaints ? listComplaints(db, actor, { customerId: h.id, pageSize: 20, sort: { id: 'createdAt', desc: true } }) : Promise.resolve(null),
    canComplaints ? listStaffForCustomer(db, actor, h.id, 'complaints.manage') : Promise.resolve([]),
    canReview ? openAadhaarQrReviews(db, h.id) : Promise.resolve([]),
  ]);
  const H = level === 2 ? 'h3' : 'h4';
  const fmtDate = (d: string) => format.dateTime(new Date(`${d}T00:00:00+05:30`), { dateStyle: 'medium' });
  const tile = (label: string, value: React.ReactNode, hint?: string) => (
    <div className="bg-surface px-4 py-3">
      <dt className="text-xs uppercase tracking-wide text-muted">{label}</dt>
      <dd className="mt-1 text-lg font-semibold text-ink">{value}</dd>
      {hint && <dd className="text-xs text-muted">{hint}</dd>}
    </div>
  );

  return (
    <div className="space-y-6">
      {seesLoans && (o.unreadableLoans ?? 0) > 0 && <Alert tone="warn">{t('overview.unreadableLoans', { count: o.unreadableLoans ?? 0 })}</Alert>}
      <dl className="grid gap-px overflow-hidden rounded-xl border border-line bg-line sm:grid-cols-2 lg:grid-cols-4">
        {seesLoans && tile(t('overview.outstanding'), <Money paise={o.outstandingPaise} />, (o.unreadableLoans ?? 0) > 0 ? t('overview.partialFigures') : t('overview.fromOpeningBalances'))}
        {seesLoans && tile(t('overview.interestDue'), <Money paise={o.interestDuePaise} />, (o.unreadableLoans ?? 0) > 0 ? t('overview.partialFigures') : t('overview.fromOpeningBalances'))}
        {seesLoans && tile(t('overview.totalDue'), <Money paise={o.outstandingPaise + o.interestDuePaise} />)}
        {tile(t('overview.worstLtv'), o.worstLtvBps === null ? t('header.none') : `${(o.worstLtvBps / 100).toFixed(2)}%`, t('overview.worstLtvLater'))}
        {seesLoans && tile(t('overview.openLoans'), <span className="tabular-nums">{o.openLoans}</span>)}
        {tile(t('overview.openComplaints'), <span className="tabular-nums">{o.openComplaints}</span>)}
        {tile(t('overview.missingDocuments'), t('overview.missingDocumentsCount', { count: o.missingDocuments.length }), o.missingDocuments.join(', ') || undefined)}
        {tile(t('overview.riskFlags'), o.riskFlags.length === 0 ? t('header.noRiskFlags') : (
          <span className="flex flex-wrap gap-1 text-sm font-normal">{o.riskFlags.map((f) => <Badge key={f} tone="danger">{t(`riskFlags.${f}`)}</Badge>)}</span>
        ))}
      </dl>

      {((canEdit && h.aadhaarQrStatus !== 'VERIFIED') || (canReview && (h.source === 'IMPORT' || qrReviews.length > 0))) && (
        <section className="space-y-3">
          <H className="font-serif text-lg text-ink">{t('identityChecks.title')}</H>
          {canEdit && h.aadhaarQrStatus !== 'VERIFIED' && <VerifyAadhaarQr customerId={h.id} canConfirm={canReview} />}
          {canReview && <CloseAadhaarQrReview customerId={h.id} open={qrReviews} />}
          {/* Rendered for every imported customer, so the confirmation stays on screen after the flag is cleared. */}
          {canReview && h.source === 'IMPORT' && <ClearImportedUnchecked customerId={h.id} flagged={h.riskFlags.includes('IMPORTED_UNCHECKED')} />}
        </section>
      )}

      <CustomerDetailsSection
        customer={detail} headingLevel={level === 2 ? 3 : 4}
        canReveal={can(actor, 'kyc.reveal', { branchId: h.branchId })} canEdit={canEdit}
      />

      <section className="space-y-3">
        <H className="font-serif text-lg text-ink">{t('nominees.title')}</H>
        <NomineesSection
          customerId={h.id}
          canEdit={canEdit}
          // Phone, DOB and address reach the browser only for staff who may edit them (the editor needs them).
          nominees={nominees.map((n) => ({
            id: n.id, name: n.name, relation: n.relation, shareBps: n.shareBps,
            phone: canEdit ? n.phone : null, dob: canEdit ? n.dob : null, address: canEdit ? n.address : '',
          }))}
        />
      </section>

      <section className="space-y-3">
        <H className="font-serif text-lg text-ink">{t('referral.title')}</H>
        <p className="text-sm text-ink">{h.referralPartner?.name ?? t('referral.none')}</p>
        {canEdit && (
          <ReferralLinkForm
            customerId={h.id}
            current={h.referralPartner?.id ?? null}
            partners={[
              ...partners.map((p) => ({ id: p.id, name: p.name })),
              // Keep an inactive current partner selectable so saving another field does not silently unlink it.
              ...(h.referralPartner && !partners.some((p) => p.id === h.referralPartner!.id) ? [h.referralPartner] : []),
            ]}
          />
        )}
        {can(actor, 'referrals.manage') && <Link className="text-sm text-accent underline" href="/referrals">{t('referral.manage')}</Link>}
      </section>

      {complaints && (
        <section className="space-y-3">
          <H className="font-serif text-lg text-ink">{t('complaints.title')}</H>
          {complaints.rows.length === 0 ? <p className="text-sm text-muted">{t('complaints.empty')}</p> : (
            <ul className="divide-y divide-line rounded-xl border border-line">
              {complaints.rows.map((c) => (
                <li key={c.id}>
                  <Link href={`/complaints?open=${c.id}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm hover:bg-sunken">
                    <span className="min-w-0">
                      <span className="font-medium text-ink">{tr(`categories.${c.category}`)}</span>
                      <span className="ml-2 text-muted">{c.description.length > 80 ? `${c.description.slice(0, 80)}…` : c.description}</span>
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="tabular-nums text-muted">{t('complaints.due', { date: fmtDate(c.dueDate) })}</span>
                      {c.overdue && <Badge tone="danger">{tr('overdue')}</Badge>}
                      <Badge tone={STATUS_TONE[c.status]}>{tr(`statuses.${c.status}`)}</Badge>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <details className="rounded-xl border border-line p-3">
            <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium text-ink">{t('complaints.open')}</summary>
            <div className="pt-3">
              <OpenComplaintForm customerId={h.id} owners={owners} defaultDue={addDays(todayIST(), 7)} idPrefix="c360-complaint" />
            </div>
          </details>
        </section>
      )}
    </div>
  );
}

const totalsView = (s: LoanGroupSubtotal): LoanTotalsView => ({
  principal: s.principalPaise.toString(), pendingPrincipal: s.pendingPrincipalPaise.toString(),
  pendingInterest: s.pendingInterestPaise.toString(), total: s.totalPaise.toString(),
});

async function LoansTab({ h, actor, level }: { h: Customer360Header; actor: Actor; level: 2 | 3 }) {
  const t = await getTranslations('customer360');
  const tl = await getTranslations('loanTypes');
  if (!can(actor, 'loans.view', { branchId: h.branchId })) return <Alert tone="info">{t('loans.empty')}</Alert>;
  const loans = await listCustomerLoans(getDb(), actor, h.id);
  const split = loanTypeSplit(loans);
  const sum = sumLoanTypeSplit(split);
  const groups = groupLoansByType(loans);
  // 3a: start a gold loan for this customer ("What does the customer want?" with the customer already chosen).
  const canRaise = can(actor, 'requests.raise', { branchId: h.branchId });
  const H = level === 2 ? 'h3' : 'h4';
  const cell = 'px-3 py-2';
  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <H className="font-serif text-lg text-ink">{t('loans.splitTitle')}</H>
        <div className="relative overflow-x-auto rounded-xl border border-line bg-surface">
          <table data-cards className="w-full border-collapse text-sm">
            <caption className="sr-only">{t('loans.splitCaption')}</caption>
            <thead className="bg-sunken text-left text-xs uppercase tracking-wide text-muted">
              <tr>
                <th scope="col" className={cell}>{t('loans.type')}</th>
                <th scope="col" className={cn(cell, 'text-right')}>{t('loans.count')}</th>
                <th scope="col" className={cn(cell, 'text-right')}>{t('loans.principal')}</th>
                <th scope="col" className={cn(cell, 'text-right')}>{t('loans.pendingPrincipal')}</th>
                <th scope="col" className={cn(cell, 'text-right')}>{t('loans.pendingInterest')}</th>
                <th scope="col" className={cn(cell, 'text-right')}>{t('loans.totalDue')}</th>
              </tr>
            </thead>
            <tbody>
              {[...split.map((s) => ({ key: s.type, label: tl(s.type), ...s })), { key: 'total', label: t('loans.total'), ...sum }].map((r) => (
                <tr key={r.key} className={cn('border-t border-line', r.key === 'total' && 'bg-sunken font-semibold')}>
                  <th scope="row" className={cn(cell, 'text-left font-medium')}>{r.label}</th>
                  <td data-label={t('loans.count')} className={cn(cell, 'text-right tabular-nums')}>{r.count}</td>
                  <td data-label={t('loans.principal')} className={cn(cell, 'text-right')}><Money paise={r.principalPaise} /></td>
                  <td data-label={t('loans.pendingPrincipal')} className={cn(cell, 'text-right')}><Money paise={r.outstandingPaise} /></td>
                  <td data-label={t('loans.pendingInterest')} className={cn(cell, 'text-right')}><Money paise={r.interestDuePaise} /></td>
                  <td data-label={t('loans.totalDue')} className={cn(cell, 'text-right')}><Money paise={r.outstandingPaise + r.interestDuePaise} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <H className="font-serif text-lg text-ink">{t('loans.tableTitle')}</H>
          <div className="flex flex-wrap gap-2">
          {canRaise && <Link href={newLoanHref(h.id)} className={buttonClass('primary', 'sm')}>{t('loans.newLoan')}</Link>}
          {loans.length > 0 && (
            <a href={`/customers/${h.cid}/loans-export`} download className={buttonClass('secondary', 'sm')} aria-describedby="loans-export-hint">
              {t('loans.export')}
            </a>
          )}
          </div>
        </div>
        {loans.length > 0 && <p id="loans-export-hint" className="text-xs text-muted">{t('loans.exportHint')}</p>}
        {loans.some((l) => l.balanceUnreadable) && <Alert tone="warn">{t('loans.unreadableWarning')}</Alert>}
        {loans.length === 0 ? <Card><EmptyState title={t('loans.empty')} /></Card> : (
          <GroupedLoansTable
            grand={totalsView(grandTotalOf(groups))}
            groups={groups.map((g) => ({
              type: g.type,
              label: tl(g.type),
              subtotal: totalsView(g.subtotal),
              loans: g.loans.map((l) => ({
                id: l.id, sno: l.legacySno, concern: l.concernCode, subHead: l.subHead, status: l.status,
                sourceLabel: t(`loans.source${l.source}`), loanDate: l.loanDate,
                roi: l.roiBpsPerMonth === null ? null : t('loans.roiValue', { rate: (l.roiBpsPerMonth / 100).toFixed(2) }),
                principal: l.principalPaise.toString(), pendingPrincipal: l.balance.principalPaise.toString(),
                pendingInterest: interestDueOf(l.balance).toString(), total: l.balance.totalPaise.toString(), asOf: l.balance.asOf,
                monthsDue: l.balance.monthsDue, lastPaidDate: l.balance.lastPaidDate,
                lastPaid: l.balance.lastPaidPaise === null ? null : l.balance.lastPaidPaise.toString(),
                vehicle: [l.vehicleNo, l.vehicleName].filter(Boolean).join(' ') || null, followBy: l.followByName, support: l.supportName,
                unreadable: l.balanceUnreadable === true,
                href: loanHref(l.id),
                pendingNote: l.balancePending ? t(`loans.pending.${l.balancePending}`) : null,
                legacy: legacyTermEntries(l.legacyTerms).map((e) => ({
                  label: e.key === 'source' ? t('loans.legacy.where') : t(`loans.legacy.${e.key}`),
                  value: e.key === 'source' ? t('loans.legacy.source', { sheet: e.sheet, row: e.row })
                    : 'paise' in e ? formatINR(BigInt(e.paise), { paise: 'auto' }) : e.text,
                })),
              })),
            }))}
          />
        )}
      </section>
    </div>
  );
}

async function NotesTab({ h, user, level }: { h: Customer360Header; user: CurrentUser; level: 2 | 3 }) {
  const format = await getFormatter();
  const db = getDb();
  // Opening the notes closes this person's @mention reminders for the customer (a read receipt, not a change to the customer).
  // Best effort: a failed read receipt must never take the tab down (log name + reference only, D2).
  try {
    await markCustomerMentionsSeen(db, user.actor, h.id);
  } catch (e) {
    console.error('[customer360] mention read receipt failed', { name: e instanceof Error ? e.name : typeof e, ref: randomBytes(4).toString('hex') });
  }
  const [notes, staff] = await Promise.all([
    listCustomerNotes(db, user.actor, h.id),
    listStaffForCustomer(db, user.actor, h.id, 'customers.view'),
  ]);
  return (
    <NotesPanel
      customerId={h.id}
      headingLevel={level}
      staff={staff.filter((s) => s.id !== user.staff.id)}
      notes={notes.map((n) => ({
        id: n.id, body: n.body, pinned: n.pinned, authorName: n.authorName, mentions: n.mentions.map((m) => m.name),
        when: format.dateTime(n.createdAt, { dateStyle: 'medium', timeStyle: 'short' }),
      }))}
    />
  );
}

const TIMELINE_PAGE = 50;

async function TimelineTab({
  h, actor, before, href,
}: { h: Customer360Header; actor: Actor; before?: string; href: (p: Record<string, string | null>) => string }) {
  const t = await getTranslations('customer360.timeline');
  const tRisk = await getTranslations('customer360.riskFlags');
  const tDoc = await getTranslations('documents.types');
  const format = await getFormatter();
  const detailText = (d: TimelineDetail): string => {
    switch (d.key) {
      case 'fields': return t('detail.fields', { fields: d.fields.map((f) => t(`fields.${f}`)).join(', ') });
      case 'imported': return t('detail.imported', d.values);
      case 'kyc': return t('detail.kyc', d.values);
      case 'document': return t('detail.document', { type: tDoc(d.values.type), version: d.values.version });
      case 'flags': return [
        d.added.length ? t('detail.flagsAdded', { flags: d.added.map((f) => tRisk(f)).join(', ') }) : null,
        d.removed.length ? t('detail.flagsRemoved', { flags: d.removed.map((f) => tRisk(f)).join(', ') }) : null,
      ].filter(Boolean).join(' · ');
    }
  };
  const beforeDate = before && !Number.isNaN(Date.parse(before)) ? new Date(before) : undefined;
  const events = await listCustomerEvents(getDb(), actor, h.id, { before: beforeDate, limit: TIMELINE_PAGE });
  const last = events.at(-1);
  return (
    <div className="space-y-4">
      {events.length === 0 ? <p className="text-sm text-muted">{t('empty')}</p> : (
        <ol aria-label={t('caption')} className="divide-y divide-line rounded-xl border border-line bg-surface">
          {events.map((e) => (
            <li key={e.id} className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-2.5 text-sm">
              <span>
                <span className="font-medium text-ink">{t(`kinds.${e.kind}`)}</span>
                <span className="ml-2 text-muted">{e.actorName ? t('by', { name: e.actorName }) : t('system')}</span>
                {(() => { const d = timelineDetail(e.kind, e.summary); return d ? <span className="block text-muted">{detailText(d)}</span> : null; })()}
              </span>
              <time dateTime={e.at.toISOString()} className="tabular-nums text-muted">{format.dateTime(e.at, { dateStyle: 'medium', timeStyle: 'short' })}</time>
            </li>
          ))}
        </ol>
      )}
      <div className="flex flex-wrap gap-3">
        {beforeDate && <Link className={buttonClass('ghost', 'sm')} scroll={false} href={href({ tab: 'timeline', before: null })}>{t('newest')}</Link>}
        {events.length >= TIMELINE_PAGE && last && (
          <Link className={buttonClass('secondary', 'sm')} scroll={false} href={href({ tab: 'timeline', before: last.at.toISOString() })}>{t('older')}</Link>
        )}
      </div>
    </div>
  );
}
