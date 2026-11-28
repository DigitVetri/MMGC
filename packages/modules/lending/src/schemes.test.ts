import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { and, auditLog, eq, isRaisedException, sql } from '@mmgc/db';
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
  maxLtvBps: 7500, loanPerGramPaise: { '916': '650000' }, emiMethod: null,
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
    await expect(createScheme(t.db, md.actor, { code: 'X1', name: 'Bad', concernId, loanType: 'GOLD', config: { ...gold, loanPerGramPaise: {} } }))
      .rejects.toSatisfy((e: unknown) => e instanceof ValidationError && 'loanPerGramPaise' in e.fieldErrors);
    await expect(createScheme(t.db, md.actor, { code: 'X2', name: 'Bad purity', concernId, loanType: 'GOLD', config: { ...gold, loanPerGramPaise: { '585': '100' } } }))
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

  it('addSchemeVersion refuses a stale expectedVersion and accepts the current one', async () => {
    const r = await createScheme(t.db, md.actor, { code: 'OCC-1', name: 'Concurrency', concernId, loanType: 'GOLD', config: gold });
    await addSchemeVersion(t.db, md.actor, r.schemeId, { ...gold, rateBps: 250 }, 1);
    const stale = await addSchemeVersion(t.db, md.actor, r.schemeId, { ...gold, rateBps: 260 }, 1).catch((e: unknown) => e);
    expect(stale).toBeInstanceOf(ConflictError);
    expect((stale as ConflictError).message).toBe('Someone else changed this since you opened it. Reload to see the latest, then try again.');
    expect((await getScheme(t.db, r.schemeId)).version).toBe(2);
    await expect(addSchemeVersion(t.db, md.actor, r.schemeId, { ...gold, rateBps: 260 }, 2)).resolves.toEqual({ version: 3 });
    // Without expectedVersion the old behaviour (append on top of the latest) is kept.
    await expect(addSchemeVersion(t.db, md.actor, r.schemeId, { ...gold, rateBps: 270 })).resolves.toEqual({ version: 4 });
  });

  it('a zero or non-canonical loan per gram is refused next to the purity', async () => {
    for (const bad of ['0', '0650000']) {
      await expect(createScheme(t.db, md.actor, { code: 'LPG-0', name: 'Zero', concernId, loanType: 'GOLD', config: { ...gold, loanPerGramPaise: { '916': bad } } }))
        .rejects.toSatisfy((e: unknown) => e instanceof ValidationError && 'loanPerGramPaise.916' in e.fieldErrors);
    }
  });

  it('records the actor IP on every scheme audit row', async () => {
    const actor = { ...md.actor, ip: '203.0.113.7' };
    const r = await createScheme(t.db, actor, { code: 'IP-1', name: 'IP scheme', concernId, loanType: 'GOLD', config: gold });
    await addSchemeVersion(t.db, actor, r.schemeId, { ...gold, rateBps: 280 });
    await setSchemeActive(t.db, actor, r.schemeId, false);
    const rows = await t.db.select({ action: auditLog.action, ip: auditLog.ip }).from(auditLog)
      .where(and(eq(auditLog.entityType, 'scheme'), eq(auditLog.entityId, r.schemeId)));
    expect(rows.map((x) => x.action).sort()).toEqual(['scheme.created', 'scheme.deactivated', 'scheme.version_added']);
    expect(rows.every((x) => x.ip === '203.0.113.7')).toBe(true);
  });
});
