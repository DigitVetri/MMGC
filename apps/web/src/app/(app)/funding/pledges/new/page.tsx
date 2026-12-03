// Stage 7 · B: /funding/pledges/new — the Banker proposes a pledge (whole lots of one branch; the rules in Settings apply).
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { pledgeFormOptions } from '@mmgc/funding';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { ProposePledgeForm } from '../../pledge-forms';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f-]{36}$/;

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await requireUser({ permission: 'pledges.manage' });
  const t = await getTranslations('funding.pledge');
  const o = await pledgeFormOptions(getDb(), user.actor);
  const q = await searchParams;
  // Stage 7 · C: from an optimiser plan (?member=&ib=&lots=a,b&amount=rupees&tenure=days).
  const prefill = q.member && UUID.test(q.member) && q.ib && UUID.test(q.ib) ? {
    memberId: q.member, institutionBranchId: q.ib, lotIds: (q.lots ?? '').split(',').filter((x) => UUID.test(x)),
    amountRupees: /^\d+(\.\d{1,2})?$/.test(q.amount ?? '') ? q.amount! : '', tenureDays: Number(q.tenure) || 0,
  } : null;
  const ready = o.members.length > 0 && o.institutionBranches.length > 0 && o.lots.length > 0;
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <PageHeader title={t('newTitle')} subtitle={t('newSubtitle')} />
      {!ready ? <p className="text-sm text-muted">{t('noOptions')}</p> : (
        <section className="rounded-xl border border-line bg-surface p-4">
          {prefill && <p className="mb-3 text-sm text-muted">{t('fromPlan')}</p>}
          <ProposePledgeForm
            prefill={prefill}
            members={o.members.map((m) => ({ id: m.id, label: t('memberOption', { ref: m.ref, name: m.name, headroom: formatINR(m.headroomPaise) }) }))}
            institutionBranches={o.institutionBranches.map((b) => ({ id: b.id, label: t('institutionOption', { label: b.label, pct: b.ratePct }), tenures: b.tenures }))}
            lots={o.lots.map((l) => ({
              id: l.id, branch: l.branchName,
              label: t('lotOption', { lotNo: l.lotNo, branch: l.branchName, grams: (l.netMg / 1000).toFixed(3), who: l.owner === 'STOCK' ? t('ownStock') : `${l.customerName ?? ''} · ${l.subHead ?? ''}` }),
            }))}
          />
        </section>
      )}
    </div>
  );
}
