'use client';
// Owner: 3a track F. "Explain this amount": the side panel around the shared AccrualBreakdown (track A's component, moved
// to components/ at the integration) — every breakdown line of the accrual with its formula (spec §2.5).
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, SidePanel } from '@mmgc/ui';
import { AccrualBreakdown } from '@/components/accrual-breakdown';
import { fromAccrualWire, type AccrualWire } from '@/lib/accrual-wire';

export function ExplainDrawer({ accrual }: { accrual: AccrualWire }) {
  const t = useTranslations('goldLoan');
  const tc = useTranslations('common');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)} aria-haspopup="dialog">{t('loan.explain')}</Button>
      <SidePanel
        open={open}
        title={t('loan.explainTitle')}
        subtitle={t('loan.asOf', { date: accrual.asOf })}
        onClose={() => setOpen(false)}
        labels={{ close: tc('close'), prev: tc('panelPrev'), next: tc('panelNext'), expand: tc('panelExpand'), position: (i, n) => tc('panelPosition', { index: i, total: n }) }}
      >
        <div className="space-y-4">
          <p className="text-sm text-muted">{t('loan.explainIntro')}</p>
          <AccrualBreakdown accrual={fromAccrualWire(accrual)} />
        </div>
      </SidePanel>
    </>
  );
}
