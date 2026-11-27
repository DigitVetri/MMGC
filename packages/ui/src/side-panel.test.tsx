import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SidePanel } from './side-panel';

const labels = { close: 'Close', prev: 'Previous', next: 'Next', expand: 'Open full page', position: (i: number, t: number) => `${i} of ${t}` };

describe('SidePanel', () => {
  it('closes on Escape and moves with arrow keys (F2)', () => {
    const onClose = vi.fn(), onPrev = vi.fn(), onNext = vi.fn();
    render(
      <SidePanel open title="Srinivasan Guarantor" onClose={onClose} onPrev={onPrev} onNext={onNext} position={{ index: 6, total: 1845 }} labels={labels}>
        <input aria-label="note" />
      </SidePanel>,
    );
    expect(screen.getByRole('dialog', { name: 'Srinivasan Guarantor' })).toBeTruthy();
    expect(screen.getByText('7 of 1845')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'ArrowDown' });
    fireEvent.keyDown(document, { key: 'ArrowUp' });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect([onNext.mock.calls.length, onPrev.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 1, 1]);
  });
  it('ignores arrow keys while typing in a field', () => {
    const onNext = vi.fn();
    render(<SidePanel open title="X" onClose={() => {}} onNext={onNext} labels={labels}><input aria-label="note" /></SidePanel>);
    fireEvent.keyDown(screen.getByLabelText('note'), { key: 'ArrowDown' });
    expect(onNext).not.toHaveBeenCalled();
  });
  it('renders nothing when closed', () => {
    render(<SidePanel open={false} title="X" onClose={() => {}} labels={labels}>x</SidePanel>);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
