// Owner: Stage 4 track D. Gold position by location / concern / purity / status, drill-down, export (PDF §9.5, §5.1).
import { Suspense } from 'react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { goldPositionDetail, positionLotsDetail, POSITION_PAGE_SIZE, type GoldPosition, type PositionTotalsRow } from '@mmgc/custody';
import { isIsoDate, isUuid, todayIST } from '@mmgc/domain';
import { dayLabel } from '@mmgc/lending';
import { DomainError, branchScope, listBranches } from '@mmgc/platform';
import { Alert, Badge, Button, Field, Input, PageHeader, Select, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { drillQuery, fixedMessageKey, gramsText, positionView, rupeesText } from './_lib/position-view-model';
import { PositionTables } from './position-tables';

type SP = Promise<{ asOf?: string; branch?: string; open?: string; lp?: string }>;

export default async function Page({ searchParams }: { searchParams: SP }) {
  const user = await requireUser({ permission: 'goldPosition.view' });
  const sp = await searchParams;
  const t = await getTranslations('goldPosition');
  const db = getDb();
  const today = todayIST();
  const asOf = sp.asOf && isIsoDate(sp.asOf) && sp.asOf <= today ? sp.asOf : today;
  const allBranches = branchScope(user.actor, 'goldPosition.view') === null;
  const branches = allBranches ? await listBranches(db, { activeOnly: true }) : [];
  const branchId = allBranches && sp.branch && isUuid(sp.branch) && branches.some((b) => b.id === sp.branch) ? sp.branch : null;
  const position = await goldPositionDetail(db, user.actor, { asOf, branchId });

  const labelOf = (r: PositionTotalsRow) => {
    const k = fixedMessageKey(r.key);
    return k ? t(k) : r.label;
  };
  const view = positionView(position, labelOf);
  const exportHref = `/custody/position/export?${new URLSearchParams({ asOf, ...(branchId ? { branch: branchId } : {}) })}`;

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader
        title={t('title')}
        subtitle={t('liveNote')}
        actions={<a href={exportHref} className={buttonClass('secondary')} download>{t('filters.export')}</a>}
      />
      <form method="get" className="flex flex-wrap items-end gap-3" aria-label={t('filters.legend')}>
        <Field label={t('filters.asOf')} htmlFor="pos-asof" hint={t('filters.asOfHint')}>
          <Input id="pos-asof" name="asOf" type="date" max={today} defaultValue={asOf} className="min-h-11" />
        </Field>
        {allBranches && (
          <Field label={t('filters.branch')} htmlFor="pos-branch">
            <Select id="pos-branch" name="branch" defaultValue={branchId ?? ''} className="min-h-11">
              <option value="">{t('filters.allBranches')}</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
        )}
        <Button type="submit" variant="secondary">{t('filters.show')}</Button>
      </form>
      <RateNotes position={position} asOf={asOf} />
      <Suspense>
        <PositionTables view={view} panelTitle={panelTitleOf(view, sp.open)}>
          {sp.open ? <DrillDown open={sp.open} page={sp.lp} asOf={asOf} branchId={branchId} /> : null}
        </PositionTables>
      </Suspense>
    </div>
  );
}

const panelTitleOf = (view: ReturnType<typeof positionView>, open: string | undefined) =>
  !open ? '' : [view.total, ...view.sections.flatMap((s) => s.lines)].find((l) => l.id === open)?.label ?? '';

async function RateNotes({ position, asOf }: { position: GoldPosition; asOf: string }) {
  const t = await getTranslations('goldPosition');
  const missing = position.byPurity.filter((r) => r.valuePaise === null && r.key !== 'PURITY:UNSPLIT').map((r) => r.label);
  const corrected = position.byPurity.some((r) => r.key === 'PURITY:UNSPLIT');
  return (
    <div className="space-y-2">
      {position.rateDate === null
        ? <Alert tone="warn">{t('rate.none', { date: dayLabel(asOf) })}</Alert>
        : <p className="text-sm text-muted">{position.rateDate === asOf ? t('rate.at', { date: dayLabel(position.rateDate) }) : t('rate.older', { date: dayLabel(position.rateDate) })}</p>}
      {position.rateDate !== null && missing.length > 0 && <Alert tone="warn">{t('rate.partial', { date: dayLabel(position.rateDate), purities: missing.join(', ') })}</Alert>}
      {corrected && <Alert tone="info">{t('rate.corrected')}</Alert>}
      {position.importedLoansWithoutLot > 0 && <Alert tone="warn">{t('imported', { count: position.importedLoansWithoutLot })}</Alert>}
    </div>
  );
}

/** The lots behind the opened number (50 a page; each row is the lot's share of that number). */
async function DrillDown({ open, page, asOf, branchId }: { open: string; page?: string; asOf: string; branchId: string | null }) {
  const user = await requireUser({ permission: 'goldPosition.view' });
  const t = await getTranslations('goldPosition');
  const q = drillQuery(open);
  if (!q) return <Alert tone="danger">{t('drill.notFound')}</Alert>;
  const p = page && /^[1-9]\d{0,4}$/.test(page) ? Number(page) : 1;
  let result: Awaited<ReturnType<typeof positionLotsDetail>>;
  try {
    result = await positionLotsDetail(getDb(), user.actor, { ...q, asOf, branchId, page: p });
  } catch (e) {
    if (e instanceof DomainError) return <Alert tone="danger">{t('drill.failed')}</Alert>;
    throw e;
  }
  const pages = Math.max(1, Math.ceil(result.total / POSITION_PAGE_SIZE));
  // Where a lot is, in goldPosition.json's words (review m1): a counter / locker keeps its name (data).
  const placeText = (place: { key: string; holderName: string | null }, label: string) => {
    if (place.key === 'TRANSIT' && place.holderName) return t('drill.inTransitWith', { name: place.holderName });
    const k = fixedMessageKey(place.key);
    return k ? t(k) : label;
  };
  const pageHref = (n: number) => `?${new URLSearchParams({ asOf, ...(branchId ? { branch: branchId } : {}), open, lp: String(n) })}`;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">{t('drill.count', { count: result.total })}</p>
      {'purityPpt' in q || 'purityUnsplit' in q ? <p className="text-xs text-muted">{t('drill.purityNote')}</p> : null}
      {result.rows.length === 0 ? <p className="text-sm text-muted">{t('drill.empty')}</p> : (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {result.rows.map((r) => (
            <li key={r.lotId} className="space-y-1 p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Link href={`/custody/lots/${r.lotId}`} className="min-h-11 content-center font-semibold text-navy underline-offset-2 hover:underline sm:min-h-0">{r.lotNo}</Link>
                <span className="flex gap-1">
                  <Badge tone="neutral">{t(`statuses.${r.status}`)}</Badge>
                  {r.frozen && <Badge tone="danger">{t('drill.frozen')}</Badge>}
                </span>
              </div>
              <dl className="grid grid-cols-2 gap-x-3 gap-y-1">
                <dt className="text-muted">{t('drill.place')}</dt><dd>{placeText(r.place, r.placeLabel)}</dd>
                {r.loanSubHead && <><dt className="text-muted">{t('drill.loan')}</dt><dd>{r.loanSubHead}</dd></>}
                <dt className="text-muted">{t('drill.net')}</dt><dd className="tabular-nums">{gramsText(r.netMg)}</dd>
                <dt className="text-muted">{t('drill.value')}</dt><dd className="tabular-nums">{r.valuePaise === null ? t('notValued') : rupeesText(r.valuePaise)}</dd>
              </dl>
            </li>
          ))}
        </ul>
      )}
      {pages > 1 && (
        <nav className="flex items-center justify-between gap-2" aria-label={t('drill.page', { page: p, pages })}>
          {p > 1 ? <Link scroll={false} href={pageHref(p - 1)} className={buttonClass('secondary', 'sm')}>{t('drill.prevPage')}</Link> : <span />}
          <span className="text-xs text-muted">{t('drill.page', { page: p, pages })}</span>
          {p < pages ? <Link scroll={false} href={pageHref(p + 1)} className={buttonClass('secondary', 'sm')}>{t('drill.nextPage')}</Link> : <span />}
        </nav>
      )}
    </div>
  );
}
