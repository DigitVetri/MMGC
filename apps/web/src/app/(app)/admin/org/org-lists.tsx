'use client';
import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import { Badge, Card, CardBody, CardHeader, DataTable, SidePanel } from '@mmgc/ui';
import { useListPanel } from '@/components/use-list-panel';
import { CreateBranchForm, CreateConcernForm, EditBranchForm, EditConcernForm } from './org-forms';

export interface BranchRow { id: string; code: string; name: string; address: string; active: boolean }
export interface ConcernRow { id: string; code: string; name: string; active: boolean }

const BRANCH = 'branch:';
const CONCERN = 'concern:';

function StatusBadge({ active }: { active: boolean }) {
  const t = useTranslations('common');
  return active ? <Badge tone="ok">{t('active')}</Badge> : <Badge>{t('inactive')}</Badge>;
}

export function OrgLists({ branches, concerns }: { branches: BranchRow[]; concerns: ConcernRow[] }) {
  const t = useTranslations();
  const panel = useListPanel();
  const lastId = useRef<string | null>(null);
  useEffect(() => { if (panel.openId) lastId.current = panel.openId; }, [panel.openId]);


  const branchCols = useMemo<ColumnDef<BranchRow, unknown>[]>(() => [
    { id: 'code', accessorKey: 'code', header: t('org.code'), enableSorting: false, meta: { label: t('org.code') }, cell: ({ row }) => <span className="font-mono">{row.original.code}</span> },
    { id: 'name', accessorKey: 'name', header: t('org.name'), enableSorting: false, meta: { label: t('org.name') } },
    { id: 'address', accessorKey: 'address', header: t('org.address'), enableSorting: false, meta: { label: t('org.address') }, cell: ({ row }) => <span className="text-muted">{row.original.address}</span> },
    { id: 'status', header: t('staff.status'), enableSorting: false, meta: { label: t('staff.status') }, cell: ({ row }) => <StatusBadge active={row.original.active} /> },
  ], [t]);
  const concernCols = useMemo<ColumnDef<ConcernRow, unknown>[]>(() => [
    { id: 'code', accessorKey: 'code', header: t('org.code'), enableSorting: false, meta: { label: t('org.code') }, cell: ({ row }) => <span className="font-mono">{row.original.code}</span> },
    { id: 'name', accessorKey: 'name', header: t('org.name'), enableSorting: false, meta: { label: t('org.name') } },
    { id: 'status', header: t('staff.status'), enableSorting: false, meta: { label: t('staff.status') }, cell: ({ row }) => <StatusBadge active={row.original.active} /> },
  ], [t]);

  const { openId, open, replaceOpen } = panel;
  const onOpen = (id: string) => (openId ? replaceOpen(id) : open(id));
  const branch = openId?.startsWith(BRANCH) ? branches.find((b) => b.id === openId.slice(BRANCH.length)) : undefined;
  const concern = openId?.startsWith(CONCERN) ? concerns.find((c) => c.id === openId.slice(CONCERN.length)) : undefined;
  const activeIn = (prefix: string) => (openId?.startsWith(prefix) ? openId : null);

  let title = '';
  let body: ReactNode = null;
  if (branch) { title = branch.name; body = <EditBranchForm key={branch.id} branch={branch} />; }
  else if (concern) { title = concern.name; body = <EditConcernForm key={concern.id} concern={concern} />; }
  else if (openId) { title = t('org.notFoundTitle'); body = <p className="text-sm">{t('org.notFound')}</p>; }

  return (
    <>
      <Card>
        <CardHeader title={t('org.branches')} />
        <CardBody className="space-y-4">
          <CreateBranchForm />
          <DataTable
            columns={branchCols} data={branches} getRowId={(r) => BRANCH + r.id} caption={t('org.branches')}
            emptyText={t('org.empty')} numberLabel={t('common.number')} activeRowId={activeIn(BRANCH)}
            onRowOpen={onOpen}
          />
        </CardBody>
      </Card>
      <Card>
        <CardHeader title={t('org.concerns')} />
        <CardBody className="space-y-4">
          <CreateConcernForm />
          <DataTable
            columns={concernCols} data={concerns} getRowId={(r) => CONCERN + r.id} caption={t('org.concerns')}
            emptyText={t('org.empty')} numberLabel={t('common.number')} activeRowId={activeIn(CONCERN)}
            onRowOpen={onOpen}
          />
        </CardBody>
      </Card>
      <SidePanel
        open={!!openId}
        title={title}
        restoreFocusSelector={lastId.current ? `[data-row-id="${CSS.escape(lastId.current)}"]` : undefined}
        onClose={panel.close}
        labels={{
          close: t('common.close'), prev: t('common.panelPrev'), next: t('common.panelNext'), expand: t('common.panelExpand'),
          position: (i, total) => t('common.panelPosition', { index: i, total }),
        }}
      >
        {body}
      </SidePanel>
    </>
  );
}
