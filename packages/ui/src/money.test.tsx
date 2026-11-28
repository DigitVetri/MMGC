import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { Money } from './money';

describe('Money', () => {
  it('formats paise as rupees with Indian grouping', () => {
    const { container } = render(<Money paise={12345678n} />);
    expect(container.textContent).toBe('₹1,23,456.78');
  });
  it('accepts paise as a string', () => {
    const { container } = render(<Money paise="5901000" />);
    expect(container.textContent).toBe('₹59,010');
  });
  it('short form keeps the full amount in the title', () => {
    const { container } = render(<Money paise={64830000000n} short />);
    expect(container.textContent).toBe('₹64.83 Cr');
    expect(container.querySelector('span')?.getAttribute('title')).toBe('₹64,83,00,000.00');
  });
  it('shows an em dash for a malformed string instead of throwing', () => {
    const { container } = render(<Money paise="12.5abc" />);
    expect(container.textContent).toBe('—');
  });
});
