// Stage 9 · D: /me/payslips — the signed-in person's approved months, each with earnings, deductions and net pay.
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { myPayslips } from '@mmgc/hrms';
import { getSetting } from '@mmgc/platform';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';
const card = 'space-y-2 rounded-xl border border-line bg-surface p-4';
const inr = (p: unknown) => formatINR(BigInt(String(p ?? '0')), { paise: 'always' });

export default async function MyPayslipsPage() {
  const user = await requireUser({ permission: 'attendance.self' });
  const t = await getTranslations('hr.payroll');
  const db = getDb();
  const [slips, defs] = await Promise.all([myPayslips(db, user.actor), getSetting(db, 'payroll.components')]);
  const names = new Map((defs?.components ?? []).map((c) => [c.code, c.name]));
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title={t('slipsTitle')} subtitle={t('slipsSubtitle')} />
      {!slips ? <p className="text-sm text-muted">{t('noRecord')}</p> : slips.rows.length === 0 ? <p className="text-sm text-muted">{t('noSlips')}</p> : slips.rows.map((s) => {
        const r = s.result as Record<string, unknown> & { earned: Record<string, string> };
        return (
          <section key={s.month} className={card}>
            <h2 className="font-semibold">{s.month} · {slips.employee.fullName} ({slips.employee.code})</h2>
            <div className="grid gap-4 text-sm sm:grid-cols-2">
              <dl className="space-y-1">
                <dt className="text-xs text-muted">{t('earnings')}</dt>
                {Object.entries(r.earned ?? {}).map(([k, v]) => <div key={k} className="flex justify-between"><span>{names.get(k) ?? k}</span><span className="tabular-nums">{inr(v)}</span></div>)}
                {s.adjustments.filter((a) => a.kind === 'EARNING').map((a, i) => <div key={i} className="flex justify-between"><span>{a.label}</span><span className="tabular-nums">{inr(a.paise)}</span></div>)}
              </dl>
              <dl className="space-y-1">
                <dt className="text-xs text-muted">{t('deductions')}</dt>
                {([['pf', 'pfEmployee'], ['esi', 'esiEmployee'], ['pt', 'pt']] as const).filter(([, k]) => r[k] !== '0').map(([l, k]) => <div key={k} className="flex justify-between"><span>{t(l)}</span><span className="tabular-nums">{inr(r[k])}</span></div>)}
                {s.adjustments.filter((a) => a.kind === 'DEDUCTION').map((a, i) => <div key={i} className="flex justify-between"><span>{a.label}</span><span className="tabular-nums">{inr(a.paise)}</span></div>)}
              </dl>
            </div>
            <p className="flex justify-between border-t border-line pt-2 font-semibold"><span>{t('netPay')}</span><span className="tabular-nums">{inr(r.net)}</span></p>
          </section>
        );
      })}
    </div>
  );
}
