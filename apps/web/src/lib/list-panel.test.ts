import { describe, expect, it } from 'vitest';
import { paramsSnapshot, shouldGoBack } from './list-panel';

describe('list-panel history decision', () => {
  it('snapshot ignores open and param order', () => {
    expect(paramsSnapshot('b=2&open=x&a=1')).toBe(paramsSnapshot('a=1&b=2'));
  });
  it('goes back only when a snapshot exists and other params are unchanged', () => {
    const snap = paramsSnapshot('sort=name&open=1');
    expect(shouldGoBack(snap, 'sort=name&open=2')).toBe(true);
    expect(shouldGoBack(snap, 'sort=-name&open=2')).toBe(false);
    expect(shouldGoBack(snap, 'sort=name&q=a&open=2')).toBe(false);
    expect(shouldGoBack(undefined, 'sort=name&open=2')).toBe(false);
  });
});
