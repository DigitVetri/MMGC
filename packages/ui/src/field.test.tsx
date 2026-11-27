import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Field } from './field';
import { Input } from './input';

describe('Field', () => {
  it('links hint to the control', () => {
    render(<Field label="PIN" htmlFor="pin" hint="Six digits"><Input id="pin" /></Field>);
    const input = screen.getByLabelText('PIN');
    expect(input.getAttribute('aria-describedby')).toBe('pin-hint');
    expect(input.getAttribute('aria-invalid')).toBe('false');
    expect(document.getElementById('pin-hint')?.textContent).toBe('Six digits');
  });
  it('links error to the control and marks it invalid', () => {
    render(<Field label="PIN" htmlFor="pin" hint="Six digits" error="Too short"><Input id="pin" /></Field>);
    const input = screen.getByLabelText('PIN');
    expect(input.getAttribute('aria-describedby')).toBe('pin-hint pin-error');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById('pin-hint')).not.toBeNull();
    expect(document.getElementById('pin-error')).not.toBeNull();
  });
  it('does not override explicit props', () => {
    render(<Field label="PIN" htmlFor="pin" error="Bad"><Input id="pin" aria-describedby="custom" /></Field>);
    expect(screen.getByLabelText('PIN').getAttribute('aria-describedby')).toBe('custom');
  });
});
