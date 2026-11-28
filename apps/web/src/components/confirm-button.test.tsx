// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

let pending = false;
vi.mock('react-dom', async (orig) => ({ ...(await orig<typeof import('react-dom')>()), useFormStatus: () => ({ pending }) }));

import { SidePanel } from '@mmgc/ui';
import { ConfirmButton } from './confirm-button';

const el = (key?: string) => (
  <ConfirmButton label="Delete" confirmLabel="Yes, delete" cancelLabel="Cancel" resetKey={key} />
);

afterEach(() => { cleanup(); pending = false; });

describe('ConfirmButton', () => {
  it('arms on click, focuses the confirm button and groups the armed state', () => {
    render(el());
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const confirm = screen.getByRole('button', { name: 'Yes, delete' });
    expect(document.activeElement).toBe(confirm);
    expect(screen.getByRole('group', { name: 'Delete' })).toBeTruthy();
  });
  it('disarms when resetKey changes', () => {
    const { rerender } = render(el('a'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.queryByRole('button', { name: 'Yes, delete' })).not.toBeNull();
    rerender(el('b'));
    expect(screen.queryByRole('button', { name: 'Yes, delete' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy();
  });
  it('arming swaps in a fresh button, so the arming click can never also submit the form', () => {
    const onSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    render(<form onSubmit={onSubmit}>{el()}</form>);
    const armButton = screen.getByRole('button', { name: 'Delete' });
    fireEvent.click(armButton);
    expect(armButton.isConnected).toBe(false);
    expect(onSubmit).not.toHaveBeenCalled();
  });
  it('disarms on Escape', () => {
    render(el());
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.keyDown(screen.getByRole('button', { name: 'Yes, delete' }), { key: 'Escape' });
    expect(screen.queryByRole('button', { name: 'Yes, delete' })).toBeNull();
  });
  it('disarms after submit completes (pending true -> false)', () => {
    const { rerender } = render(el());
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    pending = true;
    rerender(el());
    expect(screen.queryByRole('button', { name: 'Yes, delete' })).not.toBeNull();
    pending = false;
    rerender(el());
    expect(screen.queryByRole('button', { name: 'Yes, delete' })).toBeNull();
  });
  it('returns focus to the arm button after Cancel or Escape', () => {
    render(el());
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.keyDown(screen.getByRole('button', { name: 'Yes, delete' }), { key: 'Escape' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete' }));
  });
  it('Escape on an armed button inside a SidePanel disarms without closing the panel', () => {
    const onClose = vi.fn();
    const labels = { close: 'Close', prev: 'P', next: 'N', expand: 'E', position: () => '' };
    render(<SidePanel open title="T" onClose={onClose} labels={labels}>{el()}</SidePanel>);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.keyDown(screen.getByRole('button', { name: 'Yes, delete' }), { key: 'Escape' });
    expect(screen.queryByRole('button', { name: 'Yes, delete' })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Delete' }), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
