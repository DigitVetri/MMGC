'use client';
// Owner: Stage 4 track B. Counters and lockers (DataTable → cards on phones) with a side panel per location: rename,
// switch off / on (two-step) and the lots in it (drill-down to the lot page).
import Link from 'next/link';
import { useEffect, useMemo, useRef } from 'react';
import { useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import type { LocationRow, LotAtLocation } from '@mmgc/custody';
import { formatGrams } from '@mmgc/domain';
import { Alert, Badge, Card, CardBody, CardHeader, DataTable, Field, Input, Select, SidePanel } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { useListPanel } from '@/components/use-list-panel';
import { IDLE, type ActionState } from '@/lib/action-state';
import { createLockerAction, renameLockerAction, setLockerActiveAction } from './actions';

export type LocationView = LocationRow & { branchName: string };

const fieldErrors = (s: ActionState) => (s.status === 'error' ? s.fieldErrors ?? {} : {});
function Result({ state }: { state: ActionState }) {
  if (state.status === 'error') return <Alert tone="danger">{state.message}</Alert>;
  if (state.status === 'ok' && state.message) return <Alert tone="ok">{state.message}</Alert>;
  return null;
}

function CreateLockerForm({ branches }: { branches: { id: string; label: string }[] }) {
  const t = useTranslations('lockers');
  const { state, pending, onSubmit } = useFormAction(createLockerAction, IDLE as ActionState);
  const fe = fieldErrors(state);
  return (
    <form method="post" onSubmit={onSubmit} className="grid gap-3 sm:grid-cols-[1fr_8rem_1fr_auto] sm:items-end">
      <Field label={t('branch')} htmlFor="lk-branch" error={fe.branchId}>
        <Select id="lk-branch" name="branchId" required defaultValue="">
          <option value="" disabled>{t('chooseBranch')}</option>
          {branches.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
        </Select>
      </Field>
      <Field label={t('code')} htmlFor="lk-code" hint={t('codeHint')} error={fe.code}>
        <Input id="lk-code" name="code" required autoCapitalize="characters" aria-invalid={!!fe.code} />
      </Field>
      <Field label={t('name')} htmlFor="lk-name" error={fe.name}>
        <Input id="lk-name" name="name" required aria-invalid={!!fe.name} />
      </Field>
      <SubmitButton pending={pending}>{t('add')}</SubmitButton>
      <div className="sm:col-span-4"><Result state={state} /></div>
    </form>
  );
}

function RenameForm({ loc }: { loc: LocationView }) {
  const t = useTranslations();
  const { state, pending, onSubmit } = useFormAction(renameLockerAction, IDLE as ActionState);
  const fe = fieldErrors(state);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3" aria-label={t('lockers.rename')}>
      <input type="hidden" name="locationId" value={loc.id} />
      <input type="hidden" name="expectedVersion" value={loc.version} />
      <Field label={t('lockers.name')} htmlFor={`ln-${loc.id}`} error={fe.name}>
        <Input id={`ln-${loc.id}`} name="name" defaultValue={loc.name} required aria-invalid={!!fe.name} />
      </Field>
      <Result state={state} />
      <SubmitButton variant="secondary" pending={pending}>{t('lockers.rename')}</SubmitButton>
    </form>
  );
}

function ActiveForm({ loc }: { loc: LocationView }) {
  const t = useTranslations();
  const { state, pending, onSubmit } = useFormAction(setLockerActiveAction, IDLE as ActionState);
  if (loc.kind === 'COUNTER') return <p className="text-sm text-muted">{t('lockers.counterAlwaysOn')}</p>;
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-2">
      <input type="hidden" name="locationId" value={loc.id} />
      <input type="hidden" name="expectedVersion" value={loc.version} />
      <input type="hidden" name="active" value={loc.active ? 'false' : 'true'} />
      {loc.active && loc.lotCount > 0 && <p className="text-sm text-muted">{t('lockers.emptyFirst', { count: loc.lotCount })}</p>}
      <ConfirmButton
        resetKey={loc.id} pending={pending} variant={loc.active ? 'danger' : 'primary'}
        label={loc.active ? t('lockers.switchOff') : t('lockers.switchOn')}
        confirmLabel={loc.active ? t('lockers.switchOffConfirm') : t('lockers.switchOnConfirm')} cancelLabel={t('common.cancel')}
      />
      <Result state={state} />
    </form>
  );
}

function LotsIn({ lots }: { lots: LotAtLocation[] }) {
  const t = useTranslations('lockers');
  if (lots.length === 0) return <p className="text-sm text-muted">{t('noLots')}</p>;
  const gross = lots.reduce((s, l) => s + l.referenceGrossMg, 0);
  const net = lots.reduce((s, l) => s + l.referenceNetMg, 0);
  return (
    <div className="space-y-2">
      <p className="text-sm tabular-nums">{t('totals', { count: lots.length, gross: formatGrams(gross), net: formatGrams(net) })}</p>
      <ul className="divide-y divide-line rounded-lg border border-line">
        {lots.map((l) => (
          <li key={l.lotId}>
            <Link href={`/custody/lots/${l.lotId}`} className="flex min-h-11 flex-wrap items-center justify-between gap-2 px-3 py-2 hover:bg-sunken">
              <span className="font-mono font-medium">{l.lotNo}</span>
              <span className="flex items-center gap-2 text-sm tabular-nums">
                {formatGrams(l.referenceNetMg)}
                {l.frozen && <Badge tone="danger">{t('frozen')}</Badge>}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function LocationsBrowser({ locations, branches, openLots }: {
  locations: LocationView[];
  branches: { id: string; label: string }[];
  openLots: LotAtLocation[];
}) {
  const t = useTranslations();
  const panel = useListPanel();
  const lastId = useRef<string | null>(null);
  useEffect(() => { if (panel.openId) lastId.current = panel.openId; }, [panel.openId]);
  const cols = useMemo<ColumnDef<LocationView, unknown>[]>(() => [
    { id: 'branch', accessorKey: 'branchName', header: t('lockers.branch'), enableSorting: false, meta: { label: t('lockers.branch') } },
    {
      id: 'kind', header: t('lockers.kind'), enableSorting: false, meta: { label: t('lockers.kind') },
      cell: ({ row }) => <Badge tone={row.original.kind === 'COUNTER' ? 'gold' : 'navy'}>{t(`lockers.kinds.${row.original.kind}`)}</Badge>,
    },
    { id: 'code', accessorKey: 'code', header: t('lockers.code'), enableSorting: false, meta: { label: t('lockers.code') }, cell: ({ row }) => <span className="font-mono">{row.original.code}</span> },
    { id: 'name', accessorKey: 'name', header: t('lockers.name'), enableSorting: false, meta: { label: t('lockers.name') } },
    { id: 'lots', accessorKey: 'lotCount', header: t('lockers.lots'), enableSorting: false, meta: { label: t('lockers.lots'), align: 'right' } },
    {
      id: 'status', header: t('lockers.status'), enableSorting: false, meta: { label: t('lockers.status') },
      cell: ({ row }) => (row.original.active ? <Badge tone="ok">{t('common.active')}</Badge> : <Badge>{t('common.inactive')}</Badge>),
    },
  ], [t]);
  const { openId, open, replaceOpen } = panel;
  const loc = openId ? locations.find((l) => l.id === openId) : undefined;
  return (
    <>
      <Card>
        <CardHeader title={t('lockers.addTitle')} />
        <CardBody><CreateLockerForm branches={branches} /></CardBody>
      </Card>
      <DataTable
        columns={cols} data={locations} getRowId={(r) => r.id} caption={t('lockers.title')} emptyText={t('lockers.empty')}
        activeRowId={openId} onRowOpen={(id) => (openId ? replaceOpen(id) : open(id))}
      />
      <SidePanel
        open={!!openId}
        title={loc ? `${loc.code} · ${loc.name}` : t('lockers.notFound')}
        subtitle={loc?.branchName}
        restoreFocusSelector={lastId.current ? `[data-row-id="${CSS.escape(lastId.current)}"]` : undefined}
        onClose={panel.close}
        labels={{
          close: t('common.close'), prev: t('common.panelPrev'), next: t('common.panelNext'), expand: t('common.panelExpand'),
          position: (i, total) => t('common.panelPosition', { index: i, total }),
        }}
      >
        {loc ? (
          <div className="space-y-6">
            <section className="space-y-2">
              <h3 className="font-semibold">{t('lockers.contents')}</h3>
              <LotsIn lots={openLots} />
            </section>
            <RenameForm key={`${loc.id}:${loc.version}`} loc={loc} />
            <ActiveForm key={`a:${loc.id}:${loc.version}`} loc={loc} />
          </div>
        ) : null}
      </SidePanel>
    </>
  );
}
