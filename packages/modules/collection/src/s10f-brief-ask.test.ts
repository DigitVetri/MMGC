// Stage 10 · F — the brief verifier drops a line with a made-up number; plain figures when AI is off; recipients; Ask runs
// the chosen query as the asker (branch scope), refuses pay / permissions / identity questions, says when it cannot
// answer, never sends long digit runs to AI, and keeps a daily limit (MDs unlimited).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeAiProvider, type RouteQuestionInput } from '@mmgc/ai';
import { morningBriefs } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { briefVerify } from '@mmgc/domain';
import { bookedLoan, setupPaymentsWorld, type PaymentsWorld } from '@mmgc/lending/testing/payments-world';
import { ConflictError, ForbiddenError, updateSetting } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { askHistory, askMmgc, buildMorningBrief, latestBrief } from './brief-ask';

let t: TestDb; let w: PaymentsWorld; let md: TestStaff; let oh: TestStaff;
beforeAll(async () => {
  t = await createTestDb();
  w = await setupPaymentsWorld(t.db);
  md = await makeStaff(t.db, { roles: ['MD'] });
  oh = await makeStaff(t.db, { roles: ['OH'] });
  await bookedLoan(t.db, w, { daysAgo: 20 });
});
afterAll(async () => { await t.drop(); });

describe('Stage 10 · F — morning brief', () => {
  it('verifier', () => {
    const f = [{ key: 'live', label: 'Live loans', value: '3 (₹1,00,000 lent)' }];
    expect(briefVerify(['{{live}} live loans.', 'About 4 new tomorrow.', '{{nope}} x', 'All calm.'], f)).toEqual({ lines: ['3 (₹1,00,000 lent) live loans.', 'All calm.'], dropped: 2 });
  });

  it('AI lines checked; recipients', async () => {
    const ai = new FakeAiProvider({ briefLines: ['Live loans stand at {{liveLoans}}.', 'Collections rose 12% overnight.', 'Waiting: {{waiting}}.'] });
    expect(await buildMorningBrief(t.db, ai)).toEqual({ built: true });
    expect(await buildMorningBrief(t.db, ai)).toEqual({ built: false });
    const [b] = await t.db.select().from(morningBriefs);
    expect(b!.source).toBe('AI');
    expect(b!.dropped).toBe(1);
    expect(b!.lines[0]).toMatch(/^Live loans stand at 1 \(₹[\d,]+ lent\)\.$/);
    expect(b!.lines.some((l) => l.includes('12%'))).toBe(false);
    expect((await latestBrief(t.db, md.actor)).brief?.id).toBe(b!.id);
    expect(await latestBrief(t.db, oh.actor)).toMatchObject({ brief: null, recipientsSet: false, allowed: false });
    await updateSetting(t.db, md.actor, 'ai.morningBrief.recipients', { who: 'MDS_AND_OH' });
    expect((await latestBrief(t.db, oh.actor)).brief?.id).toBe(b!.id);
  });
});

describe('Stage 10 · F — Ask MMGC-360', () => {
  it('runs as the asker; refuses; unknown; masks digits; limit', async () => {
    const seen: RouteQuestionInput[] = [];
    const ai = new FakeAiProvider({ route: { tool: 'OPEN_LOANS', args: {}, reason: 'live loans' } });
    const spy = Object.assign(Object.create(Object.getPrototypeOf(ai)), ai, { routeQuestion: (i: RouteQuestionInput) => { seen.push(i); return ai.routeQuestion(i); } });
    const mine = await askMmgc(t.db, spy, oh.actor, 'how many live loans, customer phone 98765 43210?');
    expect(mine).toMatchObject({ kind: 'ANSWER', answer: { tool: 'OPEN_LOANS', rows: [expect.objectContaining({ href: expect.stringMatching(/^\/loans\//) })] } });
    expect(seen[0]!.question).toBe('how many live loans, customer phone XXXXXXXXXX?');
    expect(await askMmgc(t.db, spy, oh.actor, 'what is the salary of the locker staff?')).toEqual({ kind: 'REFUSED', why: 'PAY' });
    expect(await askMmgc(t.db, new FakeAiProvider(), oh.actor, 'what is the weather')).toEqual({ kind: 'UNKNOWN', reason: 'fake: no route' });
    await expect(askMmgc(t.db, spy, w.ops.actor, 'live loans')).rejects.toBeInstanceOf(ForbiddenError);
    await updateSetting(t.db, md.actor, 'ai.ask', { perDay: 3 });
    await expect(askMmgc(t.db, spy, oh.actor, 'live loans')).rejects.toBeInstanceOf(ConflictError);
    for (let i = 0; i < 5; i += 1) await askMmgc(t.db, spy, md.actor, 'live loans');
    expect((await askHistory(t.db, oh.actor)).length).toBe(3);
    expect((await askHistory(t.db, md.actor)).length).toBe(8);
  });
});
