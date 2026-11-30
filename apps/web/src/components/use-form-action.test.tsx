// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { IDLE, type ActionState } from '@/lib/action-state';
import { useFormAction } from './use-form-action';

afterEach(cleanup);

function Harness({ action }: { action: (p: ActionState, fd: FormData) => Promise<ActionState> }) {
  const { state, pending, onSubmit } = useFormAction(action, IDLE);
  return (
    <form onSubmit={onSubmit}>
      <input name="name" aria-label="Name" defaultValue="" />
      <button type="submit">Go</button>
      <output>{state.status === 'error' ? state.message : state.status}</output>
      <span data-testid="pending">{String(pending)}</span>
    </form>
  );
}

describe('useFormAction', () => {
  it('submits FormData, shows the result and keeps what the user typed after an error', async () => {
    const action = vi.fn(async (_p: ActionState, fd: FormData): Promise<ActionState> => ({
      status: 'error', message: `bad ${String(fd.get('name'))}`,
    }));
    render(<Harness action={action} />);
    const input = screen.getByLabelText('Name') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Anand' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go' })); });
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('bad Anand'));
    expect(action).toHaveBeenCalledTimes(1);
    expect(action.mock.calls[0]![0]).toEqual(IDLE);
    expect(input.value).toBe('Anand');
  });

  it('is pending while the action runs and passes the previous state next time', async () => {
    let release!: (s: ActionState) => void;
    // The second call must settle too: a never-resolving async action would stay pending in React's global transition queue and starve later tests.
    const action = vi.fn((_p: ActionState, _fd: FormData) => new Promise<ActionState>((r) => { release = r; }))
      .mockImplementationOnce((_p: ActionState, _fd: FormData) => new Promise<ActionState>((r) => { release = r; }))
      .mockResolvedValue({ status: 'ok', message: 'again' });
    render(<Harness action={action} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go' })); });
    expect(screen.getByTestId('pending').textContent).toBe('true');
    await act(async () => { release({ status: 'ok', message: 'saved' }); });
    await waitFor(() => expect(screen.getByTestId('pending').textContent).toBe('false'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go' })); });
    expect(action.mock.calls[1]![0]).toEqual({ status: 'ok', message: 'saved' });
  });

  it('runs prepare before the action and reports a client error without calling it', async () => {
    const action = vi.fn(async (_p: ActionState, fd: FormData): Promise<ActionState> => ({ status: 'ok', message: String(fd.get('extra')) }));
    function Prep() {
      const { state, clientError, onSubmit } = useFormAction(action, IDLE as ActionState, {
        prepare: (fd) => { if (fd.get('name') === 'bad') throw new Error('Fix the name'); fd.set('extra', 'added'); },
      });
      return (
        <form onSubmit={onSubmit}>
          <input name="name" aria-label="Name" defaultValue="bad" />
          <button type="submit">Go</button>
          <output>{clientError ?? (state.status === 'ok' ? state.message : state.status)}</output>
        </form>
      );
    }
    render(<Prep />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go' })); });
    expect(screen.getByRole('status').textContent).toBe('Fix the name');
    expect(action).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'good' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go' })); });
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('added'));
  });
});

describe('useFormAction idempotency key (D3)', () => {
  it('sends the same key until a success, then a new one', async () => {
    const results: ActionState[] = [{ status: 'error', message: 'bad' }, { status: 'ok' }, { status: 'ok' }];
    const action = vi.fn(async (_p: ActionState, _fd: FormData): Promise<ActionState> => results.shift()!);
    render(<Harness action={action} />);
    const go = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go' })); });
    await go();
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('bad'));
    await go();
    await waitFor(() => expect(action).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('ok'));
    await go();
    await waitFor(() => expect(action).toHaveBeenCalledTimes(3));
    const keys = action.mock.calls.map((c) => c[1].get('idempotencyKey'));
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[1]).toBe(keys[0]); // retry after an error: same key
    expect(keys[2]).not.toBe(keys[1]); // after a success: a new key
  });
});
