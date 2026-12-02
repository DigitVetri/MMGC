// Owner: Stage 4 track D (home slot; plan §9.14 — no MD dashboard on main yet, so the card sits on the home page for
// goldPosition.view holders; the future dashboard reuses it). The gold held now: net weight, value at the latest
// approved rate (with its date), lots, in transit, frozen, and imported loans not yet in custody — each opens the position.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { goldPositionDetail, type GoldPositionDetail } from '@mmgc/custody';
import { todayIST } from '@mmgc/domain';
import { dayLabel } from '@mmgc/lending';
import { can, type Actor } from '@mmgc/platform';
import { Card, CardBody, CardHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { gramsText, partialOf, rupeesText } from '../custody/position/_lib/position-view-model';

export async function GoldPositionCard({ actor }: { actor: Actor }) {
  if (!can(actor, 'goldPosition.view')) return null;
  const t = await getTranslations('goldPosition.card');
  let p: GoldPositionDetail | null = null;
  try {
    p = await goldPositionDetail(getDb(), actor, { asOf: todayIST(), branchId: null });
  } catch (e) {
    // The home page never fails because of the card: name only, no message (it may carry query parameters).
    console.error('[home] gold position card failed', { name: e instanceof Error ? e.name : typeof e });
  }
  const partial = p ? partialOf(p.total) : null;
  return (
    <Card>
      <CardHeader title={t('title')} actions={<Link href="/custody/position" className={buttonClass('secondary', 'sm')}>{t('open')}</Link>} />
      <CardBody>
        {!p ? <p className="text-sm text-muted">{t('failed')}</p> : (
          <div className="space-y-2" data-testid="gold-position-card">
            <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="text-2xl font-semibold tabular-nums text-ink">{gramsText(p.total.netMg)}</span>
              <span className="text-sm text-muted">{t('lots', { count: p.total.count })}</span>
            </p>
            <p className="text-sm">
              {p.rateDate === null ? <span className="text-muted">{t('noRate')}</span>
                : p.total.valuePaise === null
                  ? partial
                    ? <><span className="font-semibold tabular-nums">{t('atLeast', { value: partial.atLeast, count: partial.unvalued })}</span> <span className="text-muted">{t('valueAt', { date: dayLabel(p.rateDate) })}</span></>
                    : <span className="text-muted">{t('notValued')}</span>
                  : <><span className="font-semibold tabular-nums">{rupeesText(p.total.valuePaise)}</span> <span className="text-muted">{t('valueAt', { date: dayLabel(p.rateDate) })}</span></>}
            </p>
            <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
              <li className="tabular-nums">{t('inTransit', { net: gramsText(p.inTransit.netMg) })}</li>
              <li className="tabular-nums">{t('frozen', { count: p.frozen.count })}</li>
              {p.importedLoansWithoutLot > 0 && <li>{t('imported', { count: p.importedLoansWithoutLot })}</li>}
            </ul>
          </div>
        )}
      </CardBody>
    </Card>
  );
}
