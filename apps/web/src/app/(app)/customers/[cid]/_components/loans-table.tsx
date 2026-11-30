'use client';
// Owner: T4. F4 grouped loans table: groups by type with subtotal rows, expandable rows, running # + S.No (F1).
import Link from 'next/link';
import { Fragment, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Badge, Money, type BadgeTone } from '@mmgc/ui';
import type { LoanStatus } from '@mmgc/domain';

/** Paise as decimal strings (bigint does not cross to the client as props in every runtime). */
export interface LoanTotalsView { principal: string; pendingPrincipal: string; pendingInterest: string; total: string }
export interface LoanRowView extends LoanTotalsView {
  id: string;
  sno: string | null;
  concern: string;
  subHead: string;
  status: LoanStatus;
  sourceLabel: string;
  loanDate: string | null;
  roi: string | null;
  asOf: string | null;
  monthsDue: number | null;
  lastPaidDate: string | null;
  lastPaid: string | null;
  vehicle: string | null;
  followBy: string | null;
  support: string | null;
  /** The balance could not be read from the loan's events (shown as zero, flagged). */
  unreadable: boolean;
  /** The loan page (3a: loanHref), when the viewer may open it. */
  href: string | null;
  /** Imported loans still on their sheet figures: why (shown under the as-of date), e.g. "Scheme not assigned yet". */
  pendingNote: string | null;
  /** Imported loans: what the old sheet said, as label + value (money already formatted on the server). */
  legacy: { label: string; value: string }[];
}
export interface LoanGroupView { type: string; label: string; loans: LoanRowView[]; subtotal: LoanTotalsView }

const STATUS_TONE: Record<LoanStatus, BadgeTone> = { OPEN: 'ok', REVIEW: 'warn', CLOSED: 'neutral' };

export function GroupedLoansTable({ groups, grand }: { groups: LoanGroupView[]; grand: LoanTotalsView }) {
  const t = useTranslations('customer360.loans');
  const ts = useTranslations('customer360.loanStatus');
  const tc = useTranslations('common');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) => setExpanded((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });
  const COLS = 10;
  const money = (v: string, bold = false) => <Money paise={v} className={bold ? 'font-semibold' : undefined} />;
  const notSet = t('notSet');
  let running = 0;

  const totals = (label: string, s: LoanTotalsView, grandRow = false) => (
    <tr className={grandRow ? 'border-t-2 border-line bg-sunken font-semibold' : 'border-t border-line bg-sunken/60'}>
      <th scope="row" colSpan={4} className="px-3 py-2 text-left font-semibold">{label}</th>
      <td data-label={t('principal')} className="px-3 py-2 text-right">{money(s.principal, true)}</td>
      <td data-label={t('pendingPrincipal')} className="px-3 py-2 text-right">{money(s.pendingPrincipal, true)}</td>
      <td data-label={t('pendingInterest')} className="px-3 py-2 text-right">{money(s.pendingInterest, true)}</td>
      <td data-label={t('totalDue')} className="px-3 py-2 text-right">{money(s.total, true)}</td>
      <td className="max-sm:hidden" colSpan={2} />
    </tr>
  );

  return (
    <div className="relative overflow-x-auto rounded-xl border border-line bg-surface">
      <table data-cards className="w-full border-collapse text-sm">
        <caption className="sr-only">{t('tableCaption')}</caption>
        <thead className="bg-sunken text-left text-xs uppercase tracking-wide text-muted">
          <tr>
            <th scope="col" className="w-10 px-3 py-2.5 text-right">{tc('number')}</th>
            <th scope="col" className="px-3 py-2.5">{t('sno')}</th>
            <th scope="col" className="px-3 py-2.5">{t('subHead')}</th>
            <th scope="col" className="px-3 py-2.5">{t('status')}</th>
            <th scope="col" className="px-3 py-2.5 text-right">{t('principal')}</th>
            <th scope="col" className="px-3 py-2.5 text-right">{t('pendingPrincipal')}</th>
            <th scope="col" className="px-3 py-2.5 text-right">{t('pendingInterest')}</th>
            <th scope="col" className="px-3 py-2.5 text-right">{t('totalDue')}</th>
            <th scope="col" className="px-3 py-2.5">{t('asOf')}</th>
            <th scope="col" className="px-3 py-2.5"><span className="sr-only">{t('details')}</span></th>
          </tr>
        </thead>
        {groups.map((g) => (
            <tbody key={g.type}>
              <tr className="border-t border-line bg-navy-soft/50">
                <th scope="rowgroup" colSpan={COLS} className="px-3 py-2 text-left font-serif text-base font-normal text-ink">
                  {g.label} <span className="ml-2 font-sans text-xs text-muted">{t('groupCount', { count: g.loans.length })}</span>
                </th>
              </tr>
              {g.loans.map((l) => {
                running += 1;
                const open = expanded.has(l.id);
                const detailId = `loan-detail-${l.id}`;
                return (
                  <Fragment key={l.id}>
                    <tr className="border-t border-line" data-row-id={l.id}>
                      <td data-label={tc('number')} className="px-3 py-2 text-right tabular-nums text-muted">{running}</td>
                      <td data-label={t('sno')} className="px-3 py-2 tabular-nums">{l.sno ?? '—'}</td>
                      <td data-label={t('subHead')} className="px-3 py-2">
                        {l.href ? (
                          <Link href={l.href} className="inline-flex min-h-11 items-center font-medium text-accent-ink underline underline-offset-2 sm:min-h-0">
                            {l.subHead}
                          </Link>
                        ) : <span className="font-medium text-ink">{l.subHead}</span>}
                        <span className="ml-2 text-xs text-muted">{l.concern}</span>
                      </td>
                      <td data-label={t('status')} className="px-3 py-2"><Badge tone={STATUS_TONE[l.status]}>{ts(l.status)}</Badge></td>
                      <td data-label={t('principal')} className="px-3 py-2 text-right">{money(l.principal)}</td>
                      <td data-label={t('pendingPrincipal')} className="px-3 py-2 text-right">{money(l.pendingPrincipal)}</td>
                      <td data-label={t('pendingInterest')} className="px-3 py-2 text-right">{money(l.pendingInterest)}</td>
                      <td data-label={t('totalDue')} className="px-3 py-2 text-right">{money(l.total, true)}</td>
                      <td data-label={t('asOf')} className="px-3 py-2 tabular-nums">
                        {l.unreadable ? <Badge tone="danger">{t('unreadable')}</Badge> : l.asOf ?? notSet}
                        {!l.unreadable && l.pendingNote && <span className="block text-xs text-muted">{l.pendingNote}</span>}
                      </td>
                      <td className="px-3 py-1 text-right">
                        <button
                          type="button"
                          aria-expanded={open}
                          aria-controls={detailId}
                          aria-label={open ? t('hideDetails', { subHead: l.subHead }) : t('showDetails', { subHead: l.subHead })}
                          onClick={() => toggle(l.id)}
                          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-ink hover:bg-sunken focus-visible:outline-2 focus-visible:outline-accent sm:min-h-8 sm:min-w-8"
                        >
                          <span aria-hidden>{open ? '▾' : '▸'}</span>
                        </button>
                      </td>
                    </tr>
                    {open && (
                      <tr id={detailId} className="bg-canvas/60">
                        <td colSpan={COLS} className="px-3 py-3">
                          <dl className="grid gap-x-6 gap-y-2 text-left text-sm sm:grid-cols-3">
                            {[
                              [t('loanDate'), l.loanDate ?? notSet],
                              [t('roi'), l.roi ?? notSet],
                              [t('monthsDue'), l.monthsDue === null ? notSet : String(l.monthsDue)],
                              [t('lastPaid'), l.lastPaidDate ?? notSet],
                              [t('vehicle'), l.vehicle ?? notSet],
                              [t('followBy'), l.followBy ?? notSet],
                              [t('support'), l.support ?? notSet],
                              [t('source'), l.sourceLabel],
                            ].map(([k, v]) => (
                              <div key={k} className="flex justify-between gap-3 sm:block">
                                <dt className="text-xs text-muted">{k}</dt>
                                <dd className="tabular-nums">{v}</dd>
                              </div>
                            ))}
                            <div className="flex justify-between gap-3 sm:block">
                              <dt className="text-xs text-muted">{t('lastPaidAmount')}</dt>
                              <dd>{l.lastPaid === null ? notSet : money(l.lastPaid)}</dd>
                            </div>
                            {l.legacy.length > 0 && (
                              <div className="sm:col-span-3">
                                <dt className="text-xs font-medium text-muted">{t('legacy.title')}</dt>
                                <dd>
                                  <dl className="mt-1 grid gap-x-6 gap-y-1 sm:grid-cols-3">
                                    {l.legacy.map((e) => (
                                      <div key={e.label} className="flex justify-between gap-3 sm:block">
                                        <dt className="text-xs text-muted">{e.label}</dt>
                                        <dd className="tabular-nums">{e.value}</dd>
                                      </div>
                                    ))}
                                  </dl>
                                </dd>
                              </div>
                            )}
                          </dl>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
              {totals(t('subtotal', { type: g.label }), g.subtotal)}
            </tbody>
          ))}
        <tbody>{totals(t('grandTotal'), grand, true)}</tbody>
      </table>
    </div>
  );
}
