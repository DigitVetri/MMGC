// Owner: 3a track B. Test data for the appraisal E2E specs, written straight into the throwaway E2E database (idempotent:
// every matrix project and retry may call it). Customer registration is another track's screen, so customers are inserted.
import pg from 'pg';
import { E2E_DATABASE_URL } from './env';
import { E2E } from './fixtures';

/** Today in India (YYYY-MM-DD), as the server's todayIST(). */
const todayIST = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

export const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

/** Fixed ids so every project sees the same rows. */
export const IDS = {
  scheme: '00000000-0000-4000-8000-00000000b001',
  draft: '00000000-0000-4000-8000-00000000b101',
  completed: '00000000-0000-4000-8000-00000000b102',
  waitingA11y: '00000000-0000-4000-8000-00000000b103',
  waitingFunctional: '00000000-0000-4000-8000-00000000b104',
  waitingWithdraw: '00000000-0000-4000-8000-00000000b105',
};
export const CIDS = { start: 'CID8101', waiting: 'CID8102', a11y: 'CID8103', a11yWaiting: 'CID8104', withdraw: 'CID8105' };

const SCHEME_V2 = {
  // Track A's rules added after B's branch point (dayCount, part-month and first-stub rules): test values only.
  schemaVersion: 2, interestBasis: 'MONTHLY_RATE', rateBps: 150, dayCount: 'LOAN_DAY_CHARGED_ASOF_NOT', monthlyToDaily: 'DIV_30',
  annualToDaily: null, minimumDays: 15, graceDays: 7, penalRateBps: 0, penalBasis: null, penalStart: null, penalFrom: null,
  partMonthAsFull: null, partMonthCharge: null, partMonthAppliesOn: null,
  monthCounting: 'CALENDAR_FROM_LOAN_DATE', interestDueCycle: { kind: 'MONTHLY_ON_LOAN_DAY' }, firstStubCycle: null, roundingMode: 'PAISA',
  roundingTieBreak: 'HALF_UP', roundingApplies: 'PER_BREAKDOWN_LINE', allocationOrder: ['INTEREST', 'PENAL', 'PRINCIPAL'],
  loanPerGramPaise: { '999': '500000', '916': '500000' }, maxLtvBps: 7500, tenure: { unit: 'MONTHS', count: 12 }, minAmountPaise: null,
  maxAmountPaise: null, emiMethod: null,
};

async function withDb<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: E2E_DATABASE_URL });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}

const staffId = async (c: pg.Client, mobile: string) => (await c.query<{ id: string }>('SELECT id FROM staff WHERE mobile = $1', [mobile])).rows[0]!.id;

/** An approved 999 rate for today (₹8,000/g — purity 999 is not used by the gold-rate spec), one GOLD scheme, the customers. */
export async function seedAppraisalBasics(): Promise<void> {
  await withDb(async (c) => {
    await c.query('SELECT pg_advisory_lock(8101)');
    try {
      const md1 = await staffId(c, E2E.md1.mobile);
      const md2 = await staffId(c, E2E.md2.mobile);
      const today = todayIST();
      const has = await c.query(`SELECT 1 FROM gold_rates WHERE purity = 999 AND rate_date = $1 AND status = 'APPROVED' AND rate_paise_per_gram = 800000`, [today]);
      if (!has.rowCount) {
        await c.query(
          `INSERT INTO gold_rates (rate_date, purity, rate_paise_per_gram, status, proposed_by, decided_by, decided_at) VALUES ($1, 999, 800000, 'APPROVED', $2, $3, now())`,
          [today, md1, md2],
        );
      }
      const concern = (await c.query<{ id: string }>(`SELECT id FROM concerns WHERE code = 'GRC'`)).rows[0]!.id;
      await c.query(`INSERT INTO schemes (id, code, name, concern_id, loan_type) VALUES ($1, 'E2E-GOLD', 'E2E gold scheme', $2, 'GOLD') ON CONFLICT DO NOTHING`, [IDS.scheme, concern]);
      await c.query(`INSERT INTO scheme_versions (scheme_id, version, config, created_by) VALUES ($1, 1, $2, $3) ON CONFLICT DO NOTHING`, [IDS.scheme, JSON.stringify(SCHEME_V2), md1]);
      const ho = (await c.query<{ id: string }>(`SELECT id FROM branches WHERE code = 'HO'`)).rows[0]!.id;
      for (const [cid, name] of [[CIDS.start, 'Muthu Kumar'], [CIDS.waiting, 'Saroja Devi'], [CIDS.a11y, 'Ilango Raj'], [CIDS.a11yWaiting, 'Revathi S'], [CIDS.withdraw, 'Kannan P']] as const) {
        await c.query(`INSERT INTO customers (cid, branch_id, full_name, name_normalised) VALUES ($1, $2, $3, lower($3)) ON CONFLICT (cid) DO NOTHING`, [cid, ho, name]);
      }
    } finally {
      await c.query('SELECT pg_advisory_unlock(8101)');
    }
  });
}

const customerId = async (c: pg.Client, cid: string) => (await c.query<{ id: string }>('SELECT id, branch_id FROM customers WHERE cid = $1', [cid])).rows[0]!.id;
const branchOf = async (c: pg.Client, cid: string) => (await c.query<{ branch_id: string }>('SELECT branch_id FROM customers WHERE cid = $1', [cid])).rows[0]!.branch_id;

/** A waiting appraisal (requested by Operations, not taken), as requestAppraisal makes it. */
export async function seedWaitingAppraisal(id: string, cid: string): Promise<void> {
  await seedAppraisalBasics();
  await withDb(async (c) => {
    const ops = await staffId(c, E2E.operations.mobile);
    await c.query(
      `INSERT INTO appraisals (id, customer_id, branch_id, requested_by) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
      [id, await customerId(c, cid), await branchOf(c, cid), ops],
    );
  });
}

/** For the accessibility matrix: a draft with one jewel and a completed appraisal with a recommendation, both by viewAppraiser. */
export async function seedA11yAppraisals(): Promise<void> {
  await seedAppraisalBasics();
  await seedWaitingAppraisal(IDS.waitingA11y, CIDS.a11yWaiting);
  await withDb(async (c) => {
    await c.query('SELECT pg_advisory_lock(8102)');
    try {
      if ((await c.query('SELECT 1 FROM appraisals WHERE id = $1', [IDS.completed])).rowCount) return;
      const who = await staffId(c, E2E.viewAppraiser.mobile);
      const cust = await customerId(c, CIDS.a11y);
      const branch = await branchOf(c, CIDS.a11y);
      const jewel = (appraisal: string) => c.query(
        `INSERT INTO jewels (appraisal_id, line_no, description, category, gross_mg, stone_mg, net_mg, declared_purity_ppt, tested_purity_ppt, purity_ppt, test_method, huid, created_by)
         VALUES ($1, 1, 'Gold chain', 'CHAIN', 10250, 250, 10000, 916, 916, 916, 'TOUCHSTONE', 'AB12CD', $2)`,
        [appraisal, who],
      );
      for (const id of [IDS.draft, IDS.completed]) {
        await c.query(`INSERT INTO appraisals (id, customer_id, branch_id, appraiser_staff_id) VALUES ($1, $2, $3, $4)`, [id, cust, branch, who]);
        await jewel(id);
      }
      const rate = (await c.query<{ id: string }>(`SELECT id FROM gold_rates WHERE purity = 999 AND status = 'APPROVED' ORDER BY rate_date DESC LIMIT 1`)).rows[0]!.id;
      const date = todayIST();
      const valuation = {
        rateDate: date, totalNetMg: 10000, metalValuePaise: '7240000',
        byPurity: [{ purityPpt: 916, netMg: 10000, goldRateId: rate, ratePaisePerGram: '724000', valuePaise: '7240000' }],
      };
      const row = (o: Record<string, unknown>) => ({
        schemeId: IDS.scheme, schemeVersion: 1, code: 'E2E-GOLD', name: 'E2E gold scheme', eligible: true, reasons: [], eligiblePaise: '5000000',
        ltvBps: 6906, maxLtvBps: 7500, rateBps: 150, interestBasis: 'MONTHLY_RATE', ...o,
      });
      const eligibility = {
        schemes: [row({}), row({ schemeId: '00000000-0000-4000-8000-00000000b002', code: 'OLD-GOLD', name: 'Old gold scheme', eligible: false, reasons: ['NOT_BOOKABLE'], eligiblePaise: '0', ltvBps: 0 })],
        bestFitRule: 'HIGHEST_ELIGIBLE_AMOUNT',
        bestFit: { schemeId: IDS.scheme, schemeVersion: 1, reason: { code: 'HIGHEST_ELIGIBLE_AMOUNT', params: { amount: '₹50,000' } } },
      };
      await c.query(
        `UPDATE appraisals SET status = 'COMPLETED', rate_date = $2, valuation = $3, eligibility = $4, total_net_mg = 10000, metal_value_paise = 7240000, completed_at = now() WHERE id = $1`,
        [IDS.completed, date, JSON.stringify(valuation), JSON.stringify(eligibility)],
      );
    } finally {
      await c.query('SELECT pg_advisory_unlock(8102)');
    }
  });
}

/**
 * Integration (order independence on the shared E2E database): settings are append-only, so a spec cannot unset the
 * best-fit rule another spec saved — it reads what is there and expects accordingly.
 */
export async function bestFitRuleNow(): Promise<string | null> {
  return withDb(async (c) => {
    const r = await c.query<{ value: unknown }>(`SELECT value FROM settings WHERE key = 'appraisal.bestFitRule' ORDER BY version DESC LIMIT 1`);
    return typeof r.rows[0]?.value === 'string' ? r.rows[0].value : null;
  });
}

export async function maxRateAgeNow(): Promise<number | null> {
  return withDb(async (c) => {
    const r = await c.query<{ value: unknown }>(`SELECT value FROM settings WHERE key = 'appraisal.maxRateAgeDays' ORDER BY version DESC LIMIT 1`);
    return typeof r.rows[0]?.value === 'number' ? r.rows[0].value : null;
  });
}
