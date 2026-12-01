// Owner: Stage 4 track D (home slot; plan §9.14 — no MD dashboard on main yet, so the card sits on the home page for
// goldPosition.view holders; the future dashboard reuses it). Contract placeholder: the link to the position.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { can, type Actor } from '@mmgc/platform';
import { Card, CardBody, CardHeader, buttonClass } from '@mmgc/ui';

export async function GoldPositionCard({ actor }: { actor: Actor }) {
  if (!can(actor, 'goldPosition.view')) return null;
  const t = await getTranslations('goldPosition.card');
  return (
    <Card>
      <CardHeader title={t('title')} />
      <CardBody>
        <Link href="/custody/position" className={buttonClass('secondary')}>{t('open')}</Link>
      </CardBody>
    </Card>
  );
}
