// Owner: Stage 5 track B. /accounts/bank-accounts — the "unavailable" switch with a reason (PO v6 stage5 Q1). Placeholder until the track lands (keep the gate and the h1).
import { getTranslations } from 'next-intl/server';
import { Stage5Placeholder } from '@/components/stage5-placeholder';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';

export default async function Page() {
  await requireUser({ permission: 'bankAccounts.setUnavailable' });
  const t = await getTranslations('takeoverPayouts');
  return <Stage5Placeholder title={t('bankAccountsTitle')} subtitle={t('bankAccountsSubtitle')} />;
}
