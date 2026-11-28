import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_SCHEME_CONFIG_V2, createTestDb, type TestDb } from '@mmgc/db/testing';
import { and, auditLog, eq, isRaisedException, schemeVersions, schemes, sql } from '@mmgc/db';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@mmgc/platform';
import { makeStaff, seedConcern } from '@mmgc/platform/testing';
import { isBookableSchemeConfig, type SchemeConfig, type SchemeConfigV2 } from '@mmgc/domain';
import { addSchemeVersion, createScheme, getScheme, getSchemeVersionConfig, listSchemes, setSchemeActive } from './index';

let t: TestDb;
let md: Awaited<ReturnType<typeof makeStaff>>;
let concernId: string;
beforeAll(async () => {
  t = await createTestDb();
  md = await makeStaff(t.db, { roles: ['MD'], name: 'MD One' });
  concernId = (await seedConcern(t.db, 'GRC')).id;
});
afterAll(async () => { await t.drop(); });

/** Every money rule chosen (scheme config v2). */
const gold: SchemeConfigV2 = { ...TEST_SCHEME_CONFIG_V2, loanPerGramPaise: { '916': '650000' }, allocationOrder: ['INTEREST', 'PENAL', 'PRINCIPAL'] };
/** A Stage 1 (v1) config, as older scheme versions were stored. */
const v1: SchemeConfig = {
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
    expect(list[0]!.config).toEqual({ config: gold, upgradedFrom: null, assumed: [] });
    expect(list[0]!.configError).toBeNull();
  });

  it('adds versions without changing old ones', async () => {
    const [s] = await listSchemes(t.db);
    const v2 = await addSchemeVersion(t.db, md.actor, s!.id, { ...gold, rateBps: 275 });
    expect(v2.version).toBe(2);
    const full = await getScheme(t.db, s!.id);
    expect(full.config!.config.rateBps).toBe(275);
    expect(full.versions.map((v) => [v.version, v.config?.config.rateBps])).toEqual([[2, 275], [1, 300]]);
    expect((await getSchemeVersionConfig(t.db, s!.id, 1)).config.rateBps).toBe(300);
    await expect(getSchemeVersionConfig(t.db, s!.id, 9)).rejects.toThrow(NotFoundError);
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

  it('refuses a config with a money rule not chosen, or an old (v1) config', async () => {
    const missing = await createScheme(t.db, md.actor, { code: 'X4', name: 'Missing', concernId, loanType: 'GOLD', config: { ...gold, monthlyToDaily: null } })
      .catch((e: unknown) => e);
    expect(missing).toBeInstanceOf(ValidationError);
    expect((missing as ValidationError).fieldErrors.monthlyToDaily).toBe('Choose how a monthly rate is turned into a daily rate');
    await expect(createScheme(t.db, md.actor, { code: 'X5', name: 'Old', concernId, loanType: 'GOLD', config: v1 })).rejects.toThrow(ValidationError);
    const tie = await createScheme(t.db, md.actor, { code: 'X6', name: 'Tie', concernId, loanType: 'GOLD', config: { ...gold, roundingTieBreak: null } })
      .catch((e: unknown) => e);
    expect((tie as ValidationError).fieldErrors.roundingTieBreak).toBe('Choose what happens to an exact half when rounding');
  });

  it('reads a stored v1 version as upgraded with its assumed rules; saving it again makes it bookable', async () => {
    const [s] = await t.db.insert(schemes).values({ code: 'OLD-1', name: 'Stage 1 scheme', concernId, loanType: 'GOLD' }).returning();
    await t.db.insert(schemeVersions).values({ schemeId: s!.id, version: 1, config: v1, createdBy: md.actor.staffId });
    const old = (await listSchemes(t.db)).find((x) => x.id === s!.id)!;
    expect(old.config!.upgradedFrom).toBe(1);
    expect(old.config!.assumed).toEqual([
      'dayCount', 'monthlyToDaily', 'penalStart', 'penalFrom', 'partMonthAppliesOn', 'monthCounting', 'interestDueCycle', 'roundingTieBreak', 'roundingApplies', 'allocationOrder',
    ]);
    expect(isBookableSchemeConfig(old.config!)).toBe(false);
    await addSchemeVersion(t.db, md.actor, s!.id, gold, 1);
    const saved = await getScheme(t.db, s!.id);
    expect(saved.config).toEqual({ config: gold, upgradedFrom: null, assumed: [] });
    expect(saved.versions.map((v) => [v.version, v.config?.upgradedFrom])).toEqual([[2, null], [1, 1]]);
  });

  it('an unreadable stored version is reported on its own row; the rest of the list still loads', async () => {
    const [s] = await t.db.insert(schemes).values({ code: 'BAD-1', name: 'Unreadable', concernId, loanType: 'GOLD' }).returning();
    await t.db.insert(schemeVersions).values({ schemeId: s!.id, version: 1, config: { schemaVersion: 3 }, createdBy: md.actor.staffId });
    const list = await listSchemes(t.db);
    const bad = list.find((x) => x.id === s!.id)!;
    expect(bad.config).toBeNull();
    expect(bad.configError).toBe('Scheme settings version 3 is not supported.');
    expect(list.filter((x) => x.config !== null).length).toBeGreaterThan(0);
    expect((await getScheme(t.db, s!.id)).versions[0]).toMatchObject({ config: null, configError: 'Scheme settings version 3 is not supported.' });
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
