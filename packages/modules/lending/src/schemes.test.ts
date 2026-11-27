import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { isRaisedException, sql } from '@mmgc/db';
import { ConflictError, ForbiddenError, ValidationError } from '@mmgc/platform';
import { makeStaff, seedConcern } from '@mmgc/platform/testing';
import type { SchemeConfig } from '@mmgc/domain';
import { addSchemeVersion, createScheme, getScheme, listSchemes, setSchemeActive } from './index';

let t: TestDb;
let md: Awaited<ReturnType<typeof makeStaff>>;
let concernId: string;
beforeAll(async () => {
  t = await createTestDb();
  md = await makeStaff(t.db, { roles: ['MD'], name: 'MD One' });
  concernId = (await seedConcern(t.db, 'GRC')).id;
});
afterAll(async () => { await t.drop(); });

const gold: SchemeConfig = {
  interestMethod: 'MONTHLY', rateBps: 300, monthCounting: 'CALENDAR', partMonth: 'ROUND_UP', minimumDays: 15,
  graceDays: 7, penalRateBps: 200, penalBasis: 'OVERDUE_INTEREST', rounding: 'RUPEE', tenureMonths: 12,
  maxLtvBps: 7500, ratePerGramPaise: { '916': '650000' }, emiMethod: null,
};

describe('schemes', () => {
  it('creates a scheme at version 1 and lists it', async () => {
    const r = await createScheme(t.db, md.actor, { code: 'grc-3', name: 'GRC 3% monthly', concernId, loanType: 'GOLD', config: gold });
    expect(r.version).toBe(1);
    const list = await listSchemes(t.db);
    expect(list[0]).toMatchObject({ code: 'GRC-3', concernCode: 'GRC', version: 1, active: true });
    expect(list[0]!.config.rateBps).toBe(300);
  });

  it('adds versions without changing old ones', async () => {
    const [s] = await listSchemes(t.db);
    const v2 = await addSchemeVersion(t.db, md.actor, s!.id, { ...gold, rateBps: 275 });
    expect(v2.version).toBe(2);
    const full = await getScheme(t.db, s!.id);
    expect(full.config.rateBps).toBe(275);
    expect(full.versions.map((v) => [v.version, (v.config as SchemeConfig).rateBps])).toEqual([[2, 275], [1, 300]]);
    await expect(t.db.execute(sql`UPDATE scheme_versions SET version = 9`)).rejects.toSatisfy(isRaisedException);
  });

  it('rejects bad config, unknown purity, duplicate code and non-MD', async () => {
    await expect(createScheme(t.db, md.actor, { code: 'X1', name: 'Bad', concernId, loanType: 'GOLD', config: { ...gold, ratePerGramPaise: {} } }))
      .rejects.toSatisfy((e: unknown) => e instanceof ValidationError && 'ratePerGramPaise' in e.fieldErrors);
    await expect(createScheme(t.db, md.actor, { code: 'X2', name: 'Bad purity', concernId, loanType: 'GOLD', config: { ...gold, ratePerGramPaise: { '585': '100' } } }))
      .rejects.toThrow(/purity/i);
    await expect(createScheme(t.db, md.actor, { code: 'GRC-3', name: 'Dup', concernId, loanType: 'GOLD', config: gold })).rejects.toThrow(ConflictError);
    const oh = await makeStaff(t.db, { roles: ['OH'] });
    await expect(createScheme(t.db, oh.actor, { code: 'X3', name: 'x', concernId, loanType: 'GOLD', config: gold })).rejects.toThrow(ForbiddenError);
  });

  it('can be deactivated', async () => {
    const [s] = await listSchemes(t.db);
    await setSchemeActive(t.db, md.actor, s!.id, false);
    expect((await getScheme(t.db, s!.id)).active).toBe(false);
  });
});
