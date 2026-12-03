// Owner: Stage 4 track A (loan page slot): the custody summary of the loan's gold lot — where it is, who is accountable,
// frozen, an open hand-over — with a link to its lot page. For custody.view holders; a lot outside their custody scope
// shows the link only (the lot page then says what they may see).
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { getLotPage, type LotPage } from '@mmgc/custody';
import { NotFoundError, can, type Actor } from '@mmgc/platform';
import { Badge, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { handoverSide, lotPlace } from '../../custody/_components/cards';
import { grams } from '../../custody/_components/format';

export async function CustodySection({ actor, lot }: { actor: Actor; lot: { id: string; lotNo: string } | null }) {
  if (!can(actor, 'custody.view')) return null;
  const t = await getTranslations('custody');
  let page: LotPage | null = null;
  if (lot) {
    try {
      page = await getLotPage(getDb(), actor, lot.id);
    } catch (e) {
      if (!(e instanceof NotFoundError)) throw e;
    }
  }
  return (
    <section aria-label={t('loanSection.title')} className="space-y-2 rounded-xl border border-line bg-surface p-4">
      <h2 className="font-semibold">{t('loanSection.title')}</h2>
      {lot ? (
        <>
          {page && (
            <div className="space-y-1 text-sm">
              <p className="flex flex-wrap items-center gap-2">
                <span className="font-medium tabular-nums">{t('loanSection.summary', { lotNo: page.lot.lotNo })}</span>
                {page.lot.frozen && <Badge tone="danger">{t('status.frozen')}</Badge>}
              </p>
              <p className="text-muted">
                {lotPlace(t, page.lot)}{page.lot.holderName && page.lot.location !== 'STAFF' ? ` · ${page.lot.holderName}` : ''}
                {' · '}<span className="tabular-nums">{grams(page.lot.referenceGrossMg)}</span>
              </p>
              {page.openHandover && <p className="text-muted">{t('lot.openHandover', { ref: page.openHandover.ref, to: handoverSide(t, page.openHandover.to) })}</p>}
            </div>
          )}
          <Link href={`/custody/lots/${lot.id}`} className={buttonClass('secondary')}>{t('loanSection.open')}</Link>
        </>
      ) : (
        <p className="text-sm text-muted">{t('loanSection.noLot')}</p>
      )}
    </section>
  );
}
