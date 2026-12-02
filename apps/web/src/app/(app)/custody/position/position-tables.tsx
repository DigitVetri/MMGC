'use client';
// Owner: Stage 4 track D. The position's lines, one table per dimension (cards on a phone); any line opens the lots
// behind it in the side panel (?open=<section>.<key>; Back closes it; ↑/↓ move between lines).
import { useCallback, useMemo, useRef, useEffect, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import { Card, CardHeader, DataTable, SidePanel } from '@mmgc/ui';
import { useListPanel } from '@/components/use-list-panel';
import { sectionMessageKey, type LineView, type PositionView } from './_lib/position-view-model';

/** A line with no full value: "At least ₹X" and how many lots are not valued (review I2), or "Not valued". */
function PartialValue({ line, className = '' }: { line: LineView; className?: string }) {
  const t = useTranslations('goldPosition');
  if (!line.partial) return <span className={`text-muted ${className}`}>{t('notValued')}</span>;
  return (
    <span className={`inline-block ${className}`}>
      <span className="block">{t('atLeast', { value: line.partial.atLeast })}</span>
      <span className="block text-xs font-normal text-muted">{t('notValuedCount', { count: line.partial.unvalued })}</span>
    </span>
  );
}

export function PositionTables({ view, panelTitle, children }: { view: PositionView; panelTitle: string; children: ReactNode }) {
  const t = useTranslations('goldPosition');
  const tc = useTranslations('common');
  const panel = useListPanel({ panelParams: ['lp'], dropOnSwitch: ['lp'] });
  const { openId, open, replaceOpen } = panel;
  const lastId = useRef<string | null>(null);
  useEffect(() => { if (openId) lastId.current = openId; }, [openId]);
  const onRowOpen = useCallback((id: string) => (openId ? replaceOpen(id) : open(id)), [openId, open, replaceOpen]);

  const columns = useMemo<ColumnDef<LineView, unknown>[]>(() => [
    {
      id: 'label', accessorKey: 'label', header: t('columns.group'), enableSorting: false, meta: { label: t('columns.group') },
      cell: ({ row }) => <span className="font-medium text-ink">{row.original.label}</span>,
    },
    { id: 'count', accessorKey: 'count', header: t('columns.lots'), enableSorting: false, meta: { label: t('columns.lots'), align: 'right' } },
    { id: 'net', accessorKey: 'net', header: t('columns.net'), enableSorting: false, meta: { label: t('columns.net'), align: 'right' } },
    {
      id: 'value', accessorKey: 'value', header: t('columns.value'), enableSorting: false, meta: { label: t('columns.value'), align: 'right' },
      cell: ({ row }) => row.original.value ?? <PartialValue line={row.original} />,
    },
  ], [t]);

  const order = useMemo(() => [view.total.id, ...view.sections.flatMap((s) => s.lines.map((l) => l.id))], [view]);
  const index = openId ? order.indexOf(openId) : -1;
  const prevId = index > 0 ? order[index - 1] : undefined;
  const nextId = index >= 0 && index < order.length - 1 ? order[index + 1] : undefined;

  return (
    <>
      <Card>
        <button
          type="button"
          onClick={() => onRowOpen(view.total.id)}
          data-row-id={view.total.id}
          className="grid w-full gap-3 rounded-xl p-4 text-left hover:bg-sunken focus-visible:outline-2 focus-visible:outline-accent sm:grid-cols-3"
        >
          {/* Named by what it shows (axe label-content-name-mismatch), with the action read first. */}
          <span className="sr-only">{t('openTotalPrefix')}</span>
          <span>
            <span className="block text-xs uppercase tracking-wide text-muted">{t('total')}</span>
            <span className="block text-2xl font-semibold tabular-nums text-ink">{view.total.net}</span>
          </span>
          <span>
            <span className="block text-xs uppercase tracking-wide text-muted">{t('valueLabel')}</span>
            <span className="block text-2xl font-semibold tabular-nums text-ink">{view.total.value ?? <PartialValue line={view.total} className="text-base" />}</span>
          </span>
          <span>
            <span className="block text-xs uppercase tracking-wide text-muted">{t('lotsLabel')}</span>
            <span className="block text-2xl font-semibold tabular-nums text-ink">{view.total.count}</span>
          </span>
        </button>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        {view.sections.map((s) => (
          <Card key={s.section}>
            <CardHeader title={t(`sections.${sectionMessageKey(s.section)}`)} />
            <div className="p-2">
              <DataTable
                columns={columns}
                data={s.lines}
                getRowId={(r) => r.id}
                caption={t(`captions.${sectionMessageKey(s.section)}`)}
                emptyText={t('empty')}
                activeRowId={openId}
                onRowOpen={onRowOpen}
              />
            </div>
          </Card>
        ))}
      </div>
      <SidePanel
        open={!!openId}
        title={panelTitle}
        restoreFocusSelector={lastId.current ? `[data-row-id="${CSS.escape(lastId.current)}"]` : undefined}
        onClose={panel.close}
        onPrev={prevId ? () => panel.replaceOpen(prevId) : undefined}
        onNext={nextId ? () => panel.replaceOpen(nextId) : undefined}
        position={index >= 0 ? { index, total: order.length } : undefined}
        labels={{
          close: tc('close'), prev: tc('panelPrev'), next: tc('panelNext'), expand: tc('panelExpand'),
          position: (i, total) => tc('panelPosition', { index: i, total }),
        }}
      >
        {children}
      </SidePanel>
    </>
  );
}
