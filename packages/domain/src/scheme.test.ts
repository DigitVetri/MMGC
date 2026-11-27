import { describe, expect, it } from 'vitest';
import { schemeConfigFor, type SchemeConfig } from './scheme';

const goldConfig: SchemeConfig = {
  interestMethod: 'MONTHLY',
  rateBps: 300,
  monthCounting: 'CALENDAR',
  partMonth: 'ROUND_UP',
  minimumDays: 15,
  graceDays: 7,
  penalRateBps: 200,
  penalBasis: 'OVERDUE_INTEREST',
  rounding: 'RUPEE',
  tenureMonths: 12,
  maxLtvBps: 7500,
  ratePerGramPaise: { '916': '650000', '999': '710000' },
  emiMethod: null,
};

describe('scheme config', () => {
  it('accepts a valid gold scheme', () => {
    expect(schemeConfigFor('GOLD').safeParse(goldConfig).success).toBe(true);
  });
  it('gold needs a rate per gram and a max LTV', () => {
    const r = schemeConfigFor('GOLD').safeParse({ ...goldConfig, ratePerGramPaise: {}, maxLtvBps: null });
    expect(r.success).toBe(false);
    const paths = r.error!.issues.map((i) => i.path.join('.'));
    expect(paths).toContain('ratePerGramPaise');
    expect(paths).toContain('maxLtvBps');
  });
  it('non-gold needs an EMI method', () => {
    const bike = { ...goldConfig, ratePerGramPaise: {}, maxLtvBps: null, emiMethod: null };
    expect(schemeConfigFor('BIKE').safeParse(bike).success).toBe(false);
    expect(schemeConfigFor('BIKE').safeParse({ ...bike, emiMethod: 'FLAT' }).success).toBe(true);
  });
  it('rejects a zero rate and bad purity keys', () => {
    expect(schemeConfigFor('GOLD').safeParse({ ...goldConfig, rateBps: 0 }).success).toBe(false);
    expect(schemeConfigFor('GOLD').safeParse({ ...goldConfig, ratePerGramPaise: { '22K': '1' } }).success).toBe(false);
  });
});
