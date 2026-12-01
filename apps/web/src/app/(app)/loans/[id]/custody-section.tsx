// Owner: Stage 4 track A (loan page slot): the custody summary of the loan's gold lot — where it is, who holds it, frozen,
// open hand-over — with a link to its lot page. Contract placeholder: the link only, for custody.view holders.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { can, type Actor } from '@mmgc/platform';
import { buttonClass } from '@mmgc/ui';

export async function CustodySection({ actor, lot }: { actor: Actor; lot: { id: string; lotNo: string } | null }) {
  if (!can(actor, 'custody.view')) return null;
  const t = await getTranslations('custody.loanSection');
  return (
    <section aria-label={t('title')} className="rounded-xl border border-line bg-surface p-4">
      <h2 className="mb-2 font-semibold">{t('title')}</h2>
      {lot ? (
        <Link href={`/custody/lots/${lot.id}`} className={buttonClass('secondary')}>{t('open')}</Link>
      ) : (
        <p className="text-sm text-muted">{t('noLot')}</p>
      )}
    </section>
  );
}
