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
  loanPerGramPaise: { '916': '650000', '999': '710000' },
  emiMethod: null,
};

describe('scheme config', () => {
  it('accepts a valid gold scheme', () => {
    expect(schemeConfigFor('GOLD').safeParse(goldConfig).success).toBe(true);
  });
  it('gold needs a rate per gram and a max LTV', () => {
    const r = schemeConfigFor('GOLD').safeParse({ ...goldConfig, loanPerGramPaise: {}, maxLtvBps: null });
    expect(r.success).toBe(false);
    const paths = r.error!.issues.map((i) => i.path.join('.'));
    expect(paths).toContain('loanPerGramPaise');
    expect(paths).toContain('maxLtvBps');
  });
  it('non-gold needs an EMI method', () => {
    const bike = { ...goldConfig, loanPerGramPaise: {}, maxLtvBps: null, emiMethod: null };
    expect(schemeConfigFor('BIKE').safeParse(bike).success).toBe(false);
    expect(schemeConfigFor('BIKE').safeParse({ ...bike, emiMethod: 'FLAT' }).success).toBe(true);
  });
  it('loan per gram must be a canonical positive paise amount', () => {
    for (const bad of ['0', '0650000', '-1', '1.5', '1000000000000000']) {
      expect(schemeConfigFor('GOLD').safeParse({ ...goldConfig, loanPerGramPaise: { '916': bad } }).success).toBe(false);
    }
  });
  it('rejects a zero rate and bad purity keys', () => {
    expect(schemeConfigFor('GOLD').safeParse({ ...goldConfig, rateBps: 0 }).success).toBe(false);
    expect(schemeConfigFor('GOLD').safeParse({ ...goldConfig, loanPerGramPaise: { '22K': '1' } }).success).toBe(false);
  });
});
