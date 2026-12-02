// Stage 4 · A — the global search "Gold lot" group: findLots does the matching and the branch scope (real-DB tests in
// @mmgc/custody); this slot only gates it and keeps customer data out of the results.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const custody = vi.hoisted(() => ({ findLots: vi.fn() }));
vi.mock('@mmgc/custody', () => custody);
const { searchGoldLots } = await import('./gold-lot-results');

const actor = (roles: string[]) => ({ staffId: 's', roles, branchId: 'b', ip: null }) as never;
beforeEach(() => {
  custody.findLots.mockReset();
  custody.findLots.mockResolvedValue([{
    id: 'l1', lotNo: 'LOT000001', loanSubHead: 'GRC 0001', frozen: true, status: 'UNDER_LOAN', location: 'LOCKER', locationName: 'Locker L1',
    holderName: 'Latha', referenceGrossMg: 10_250, referenceNetMg: 10_000, customerCid: 'CID00000001', customerName: 'Ravi Kumar',
  }]);
});

describe('searchGoldLots', () => {
  it('lot number, sub-head and frozen only — never the customer', async () => {
    const r = await searchGoldLots({} as never, actor(['LOCKER']), '  LOT0  ');
    expect(r).toEqual([{ id: 'l1', lotNo: 'LOT000001', loanSubHead: 'GRC 0001', frozen: true }]);
    expect(custody.findLots).toHaveBeenCalledWith({}, expect.anything(), { query: 'LOT0' });
    expect(JSON.stringify(r)).not.toMatch(/Ravi|CID0/);
  });
  it('nothing without custody.view, or for fewer than 2 characters', async () => {
    expect(await searchGoldLots({} as never, actor(['MARKETING']), 'LOT0')).toEqual([]);
    expect(await searchGoldLots({} as never, actor(['LOCKER']), ' L ')).toEqual([]);
    expect(custody.findLots).not.toHaveBeenCalled();
  });
});
