// Owner: Stage 4 track B (Q14). Imported gold: the open imported gold loans with no lot (register their gold: weights
// per purity, jewels, photos) and the registrations waiting for a second person (confirm on your own phone, or reject).
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { custodySettings, listImportedLoansWithoutLot, listLocations, listPendingOpenings } from '@mmgc/custody';
import { can, getSetting } from '@mmgc/platform';
import { Alert, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { OpeningBrowser } from './opening-browser';

export default async function Page() {
  // Registrars (Locker, OH) and confirmers (OH, Compliance) — final review I5. Confirmers see only the pending list.
  const user = await requireUser();
  const canRegister = can(user.roles, 'custody.opening.register');
  if (!canRegister && !can(user.roles, 'custody.opening.confirm')) notFound();
  const t = await getTranslations('lockers');
  const db = getDb();
  const [candidates, pending, settings, purities, locations] = await Promise.all([
    canRegister ? listImportedLoansWithoutLot(db, user.actor) : Promise.resolve([]), listPendingOpenings(db, user.actor), custodySettings(db), getSetting(db, 'gold.purities'),
    listLocations(db, user.actor),
  ]);
  const isMd = can(user.roles, 'settings.manage');
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t('openingTitle')} subtitle={t('openingSubtitle')} />
      {!settings.openingLots && (
        <Alert tone="warn">
          <span className="block">{t('opening.settingUnset')}</span>
          {isMd && <Link href="/admin/settings" className={buttonClass('secondary', 'sm', 'mt-2')}>{t('opening.openSettings')}</Link>}
        </Alert>
      )}
      {!user.actor.deviceId && <Alert tone="warn">{t('opening.signInAgain')}</Alert>}
      <OpeningBrowser
        candidates={candidates}
        pending={pending}
        purities={purities.map((p) => ({ ppt: p.ppt, label: p.label }))}
        places={locations.filter((l) => l.active).map((l) => ({ id: l.id, branchId: l.branchId, label: `${l.code} · ${l.name}` }))}
        me={user.actor.staffId}
        canConfirm={can(user.roles, 'custody.opening.confirm')}
        canRegister={canRegister}
      />
    </div>
  );
}
