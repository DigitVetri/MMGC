import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ColumnDef } from '@tanstack/react-table';
import { useState } from 'react';
import type { SortingState } from '@tanstack/react-table';
import { DataTable } from './data-table';

type Row = { id: string; name: string; ltv: number };
const data: Row[] = [
  { id: 'a', name: 'Andavar', ltv: 131 },
  { id: 'b', name: 'Mission Sports', ltv: 141 },
  { id: 'c', name: 'Natarajan', ltv: 133 },
];
const columns: ColumnDef<Row, unknown>[] = [
  { id: 'name', accessorKey: 'name', header: 'Name', meta: { label: 'Name' } },
  { id: 'ltv', accessorKey: 'ltv', header: 'LTV', meta: { label: 'LTV', align: 'right' } },
];

function Harness(props: { onOpen?: (id: string) => void; onOrder?: (ids: string[]) => void; active?: string }) {
  const [sorting, setSorting] = useState<SortingState>([]);
  return (
    <DataTable
      columns={columns} data={data} getRowId={(r) => r.id} caption="Loans" emptyText="None"
      sorting={sorting} onSortingChange={setSorting} onRowOpen={props.onOpen} onOrderChange={props.onOrder}
      activeRowId={props.active}
    />
  );
}

const firstCells = () => screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell').map((c) => c.textContent));

describe('DataTable', () => {
  it('shows the rows in the current sort order, with no running number column', () => {
    const onOrder = vi.fn();
    render(<Harness onOrder={onOrder} />);
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Name', 'LTV']);
    expect(firstCells().map((c) => c[0])).toEqual(['Andavar', 'Mission Sports', 'Natarajan']);
    // TanStack sorts number columns highest-first on the first click.
    fireEvent.click(screen.getByRole('button', { name: /LTV/ }));
    expect(firstCells().map((c) => c[0])).toEqual(['Mission Sports', 'Natarajan', 'Andavar']);
    expect(onOrder).toHaveBeenLastCalledWith(['b', 'c', 'a']);
  });
  it('opens a row on click and on Enter, and marks the active row', () => {
    const onOpen = vi.fn();
    render(<Harness onOpen={onOpen} active="c" />);
    const rows = screen.getAllByRole('row').slice(1);
    fireEvent.click(rows[1]!);
    fireEvent.keyDown(rows[0]!, { key: 'Enter' });
    expect(onOpen.mock.calls.map((c) => c[0])).toEqual(['b', 'a']);
    expect(rows[2]!.getAttribute('data-active')).toBe('true');
  });
  it('ignores clicks and Enter on interactive elements inside a row', () => {
    const onOpen = vi.fn();
    const cols: ColumnDef<Row, unknown>[] = [
      { id: 'name', accessorKey: 'name', header: 'Name', cell: (c) => <button type="button">act {String(c.getValue())}</button> },
    ];
    render(<DataTable columns={cols} data={data} getRowId={(r) => r.id} caption="L" emptyText="-" onRowOpen={onOpen} />);
    const btn = screen.getByRole('button', { name: 'act Andavar' });
    fireEvent.click(btn);
    fireEvent.keyDown(btn, { key: 'Enter' });
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole('row')[1]!);
    expect(onOpen).toHaveBeenCalledWith('a');
  });
  it('a table whose rows do not open is still reachable by keyboard when it scrolls (axe scrollable-region-focusable): its scroll box is a focusable, labelled region', () => {
    render(<DataTable columns={columns} data={data} getRowId={(r) => r.id} caption="Coverages" emptyText="None" />);
    const region = screen.getByRole('region', { name: 'Coverages' });
    expect(region.tabIndex).toBe(0);
    expect(region.querySelector('table')).not.toBeNull();
  });
  it('a table whose rows open keeps its rows as the tab stops (no extra stop on the scroll box)', () => {
    render(<Harness onOpen={() => undefined} />);
    expect(screen.queryByRole('region')).toBeNull();
  });
  it('labels cells for the phone card layout and shows the empty state', () => {
    const { container, rerender } = render(<Harness />);
    expect(container.querySelector('td[data-label="LTV"]')).not.toBeNull();
    rerender(<DataTable columns={columns} data={[]} getRowId={(r) => r.id} caption="Loans" emptyText="None here" />);
    expect(screen.getByText('None here')).toBeTruthy();
  });
  it('works without a sorting prop and updates when data changes (stable default, no render loop)', () => {
    const { rerender } = render(<DataTable columns={columns} data={data} getRowId={(r) => r.id} caption="Loans" emptyText="None" />);
    expect(firstCells().map((c) => c[0])).toEqual(['Andavar', 'Mission Sports', 'Natarajan']);
    rerender(<DataTable columns={columns} data={[...data.slice(1), { id: 'd', name: 'Zed', ltv: 100 }]} getRowId={(r) => r.id} caption="Loans" emptyText="None" />);
    expect(firstCells().map((c) => c[0])).toEqual(['Mission Sports', 'Natarajan', 'Zed']);
  });
});
