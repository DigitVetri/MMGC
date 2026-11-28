import { describe, expect, it } from 'vitest';
import { panelUpdates, paramsSnapshot, shouldGoBack } from './list-panel';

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

describe('panel-owned params (e.g. the Customer 360 tab and timeline page inside the customers panel)', () => {
  it('the snapshot also ignores params that belong to the open item, so a tab change inside the panel still lets Back close it', () => {
    const snap = paramsSnapshot('sort=name&open=1', ['tab', 'before']);
    expect(shouldGoBack(snap, 'sort=name&open=1&tab=loans&before=2026-01-01T00:00:00.000Z', ['tab', 'before'])).toBe(true);
    expect(shouldGoBack(snap, 'sort=-name&open=1&tab=loans', ['tab', 'before'])).toBe(false);
  });
  it('panelUpdates: opening starts clean, switching drops only the given params, closing drops them all', () => {
    expect(panelUpdates('open', 'CID1', { panelParams: ['tab', 'before'], dropOnSwitch: ['before'] })).toEqual({ open: 'CID1', tab: null, before: null });
    expect(panelUpdates('switch', 'CID2', { panelParams: ['tab', 'before'], dropOnSwitch: ['before'] })).toEqual({ open: 'CID2', before: null });
    expect(panelUpdates('close', null, { panelParams: ['tab', 'before'], dropOnSwitch: ['before'] })).toEqual({ open: null, tab: null, before: null });
    expect(panelUpdates('switch', 'x', {})).toEqual({ open: 'x' });
  });
});
