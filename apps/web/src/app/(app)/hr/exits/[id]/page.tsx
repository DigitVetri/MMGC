// Stage 9 · F: /hr/exits/[id] — the clearance board and the final settlement.
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { sql } from '@mmgc/db';
import { ADVANCE_PAYROLL_LABEL, CLEARANCE_DESKS, formatINR, isUuid } from '@mmgc/domain';
import { exitDetail } from '@mmgc/hrms';
import { can } from '@mmgc/platform';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { ApproveSettlementForm, ClearDeskForm, PayForm, SettlementForm } from '../../advances/forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';

export default async function ExitPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const user = await requireUser({ anyPermission: ['exits.manage', 'exits.clear', 'exits.pay'] });
  const t = await getTranslations('hr.exits');
  const db = getDb();
  const d = await exitDetail(db, user.actor, id);
  if (!d) notFound();
  const { exit: x, employee: e, desks } = d;
  const me = user.actor.staffId;
  const items = x.settlementItems ?? [];
  const banks = x.status === 'APPROVED' && !x.payPreparedBy && can(user.actor, 'exits.pay')
    ? ((await db.execute(sql`SELECT id, name FROM ledger_accounts WHERE kind = 'BANK' AND active ORDER BY name`)).rows as { id: string; name: string }[]) : [];
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <PageHeader title={`${e.fullName} (${e.code})`} subtitle={`${t(x.kind as 'RESIGNATION')} · ${t('lastDay')} ${x.lastDay} · ${x.status} · ${x.reason}`} />
      <section className={card}>
        <h2 className="font-semibold">{t('desks')}</h2>
        <ul className="space-y-2 text-sm">
          {desks.map((c) => (
            <li key={c.desk} className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
              <span>{t(c.desk)}</span>
              {c.done_at ? <span className="text-xs text-muted">{t('cleared')} {c.done_by}{c.note ? ` · ${c.note}` : ''}</span>
                : user.actor.roles.includes(CLEARANCE_DESKS[c.desk] as never) && e.staffId !== me ? <ClearDeskForm exitId={x.id} desk={c.desk} /> : <span className="text-xs text-muted">{t('pending')}</span>}
            </li>
          ))}
        </ul>
      </section>
      <section className={card}>
        <h2 className="font-semibold">{t('settlement')}</h2>
        {d.advanceLeftPaise > 0n && <p className="text-sm">{t('advanceLeft', { amount: formatINR(d.advanceLeftPaise, { paise: 'always' }) })}</p>}
        {items.length > 0 && (
          <ul className="text-sm">
            {items.map((i, k) => <li key={k} className="flex justify-between"><span>{i.kind === 'EARN' ? '+' : '−'} {i.label}</span><span className="tabular-nums">{formatINR(BigInt(i.paise), { paise: 'always' })}</span></li>)}
            <li className="flex justify-between border-t border-line pt-1 font-semibold"><span>{t('net')}</span><span className="tabular-nums">{formatINR(x.settlementNetPaise ?? 0n, { paise: 'always' })}</span></li>
          </ul>
        )}
        {(x.status === 'CLEARING' || x.status === 'PREPARED') && can(user.actor, 'exits.settle') && (
          <SettlementForm exitId={x.id} current={items.filter((i) => i.label !== ADVANCE_PAYROLL_LABEL).map((i) => `${i.kind === 'EARN' ? '+' : '-'} | ${i.label} | ${Number(i.paise) / 100}`).join('\n')} />
        )}
        {x.status === 'PREPARED' && can(user.actor, 'exits.approve') && x.preparedBy !== me && <ApproveSettlementForm exitId={x.id} />}
        {x.status === 'APPROVED' && can(user.actor, 'exits.pay') && !x.payPreparedBy && <PayForm id={x.id} idName="exitId" kind="settlement" step="prepare" banks={banks} />}
        {x.status === 'APPROVED' && can(user.actor, 'exits.pay') && x.payPreparedBy && x.payPreparedBy !== me && <PayForm id={x.id} idName="exitId" kind="settlement" step="check" banks={[]} />}
        {x.status === 'PAID' && <p className="text-sm">{t('paid')} {x.paymentRef}</p>}
      </section>
    </div>
  );
}
