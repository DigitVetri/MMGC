import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_GOLD_LOAN_CHAIN, DEFAULT_GOLD_LOAN_CHAIN_VERSION, type ChainDefinition } from '@mmgc/domain';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { ForbiddenError, NotFoundError, StaleEditError, ValidationError, listAudit } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { addChainVersion, getChain, listChainVersions } from './chains';

let t: TestDb;
let md: TestStaff;
let oh: TestStaff;
beforeAll(async () => {
  t = await createTestDb();
  md = await makeStaff(t.db, { roles: ['MD'], name: 'Meena MD' });
  oh = await makeStaff(t.db, { roles: ['OH'] });
});
afterAll(async () => { await t.drop(); });

const withoutMd: ChainDefinition = {
  schemaVersion: 1,
  steps: DEFAULT_GOLD_LOAN_CHAIN.steps
    .filter((s) => s.code !== 'MD_APPROVAL')
    .map((s) => (s.code === 'OH_APPROVAL' ? { ...s, when: null } : s)),
};

describe('chains', () => {
  it('the current GOLD_LOAN chain is the seeded default', async () => {
    const c = await getChain(t.db, 'GOLD_LOAN');
    expect(c.version).toBe(DEFAULT_GOLD_LOAN_CHAIN_VERSION);
    expect(c.definition).toEqual(DEFAULT_GOLD_LOAN_CHAIN);
    expect((await getChain(t.db, 'GOLD_LOAN', 1)).version).toBe(1);
  });
  it('unknown types and versions are not found', async () => {
    await expect(getChain(t.db, 'NOPE')).rejects.toBeInstanceOf(NotFoundError);
    await expect(getChain(t.db, 'GOLD_LOAN', 99)).rejects.toBeInstanceOf(NotFoundError);
  });
  it('only an MD (workflow.manage) lists or adds versions', async () => {
    await expect(listChainVersions(t.db, oh.actor, 'GOLD_LOAN')).rejects.toBeInstanceOf(ForbiddenError);
    await expect(addChainVersion(t.db, oh.actor, 'GOLD_LOAN', withoutMd, 2)).rejects.toBeInstanceOf(ForbiddenError);
  });
  it('validates the definition', async () => {
    const bad = { ...withoutMd, steps: withoutMd.steps.map((s) => ({ ...s, differentFrom: [] })) };
    await expect(addChainVersion(t.db, md.actor, 'GOLD_LOAN', bad, 2)).rejects.toBeInstanceOf(ValidationError);
    await expect(addChainVersion(t.db, md.actor, 'GOLD_LOAN', { schemaVersion: 1, steps: [] }, 2)).rejects.toBeInstanceOf(ValidationError);
  });
  it('appends a version (audited) and refuses a stale editor', async () => {
    expect(await addChainVersion(t.db, md.actor, 'GOLD_LOAN', withoutMd, 2, '  OH approves every amount  ')).toEqual({ version: 3 });
    await expect(addChainVersion(t.db, md.actor, 'GOLD_LOAN', withoutMd, 2)).rejects.toBeInstanceOf(StaleEditError);
    const cur = await getChain(t.db, 'GOLD_LOAN');
    expect(cur.version).toBe(3);
    expect(cur.definition).toEqual(withoutMd);
    expect(cur.note).toBe('OH approves every amount');
    expect(cur.createdByName).toBe('Meena MD');
    const list = await listChainVersions(t.db, md.actor, 'GOLD_LOAN');
    expect(list.map((v) => v.version)).toEqual([3, 2, 1]);
    const [a] = await listAudit(t.db, { entityType: 'approval_chain', entityId: 'GOLD_LOAN' });
    expect(a?.action).toBe('workflow.chain_version_added');
    expect((a?.before as { version: number }).version).toBe(2);
    expect((a?.after as { version: number }).version).toBe(3);
  });
  it('refuses an unknown request type', async () => {
    await expect(addChainVersion(t.db, md.actor, 'NOPE', withoutMd, 0)).rejects.toBeInstanceOf(NotFoundError);
  });
});
