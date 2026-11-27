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
  it('restores focus to the opener on close', () => {
    const Host = ({ open }: { open: boolean }) => (
      <>
        <button>opener</button>
        <SidePanel open={open} title="X" onClose={() => {}} labels={labels}>x</SidePanel>
      </>
    );
    const { rerender } = render(<Host open={false} />);
    const opener = screen.getByText('opener');
    opener.focus();
    rerender(<Host open />);
    expect(document.activeElement).not.toBe(opener);
    rerender(<Host open={false} />);
    expect(document.activeElement).toBe(opener);
  });
  it('ignores Escape when default prevented and arrows with modifiers', () => {
    const onClose = vi.fn(), onNext = vi.fn();
    render(<SidePanel open title="X" onClose={onClose} onNext={onNext} labels={labels}>x</SidePanel>);
    fireEvent.keyDown(document, { key: 'ArrowDown', ctrlKey: true });
    fireEvent.keyDown(document, { key: 'ArrowDown', metaKey: true });
    const ev = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true });
    ev.preventDefault();
    document.dispatchEvent(ev);
    expect(onNext).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
  it('renders nothing when closed', () => {
    render(<SidePanel open={false} title="X" onClose={() => {}} labels={labels}>x</SidePanel>);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('SidePanel focus and expand link', () => {
  it('restores focus to restoreFocusSelector (active row) in preference to a body opener', () => {
    const Host = ({ open }: { open: boolean }) => (
      <>
        <div data-row-id="r2" tabIndex={-1}>row</div>
        <SidePanel open={open} title="X" onClose={() => {}} labels={labels} restoreFocusSelector='[data-row-id="r2"]'>x</SidePanel>
      </>
    );
    const { rerender } = render(<Host open={false} />);
    (document.activeElement as HTMLElement | null)?.blur();
    rerender(<Host open />);
    rerender(<Host open={false} />);
    expect(document.activeElement).toBe(screen.getByText('row'));
  });
  it('hides the expand link on phones via max-sm:hidden', () => {
    render(<SidePanel open title="X" onClose={() => {}} expandHref="/x" labels={labels}>x</SidePanel>);
    expect(screen.getByRole('link', { name: 'Open full page' }).className).toContain('max-sm:hidden');
  });
});
