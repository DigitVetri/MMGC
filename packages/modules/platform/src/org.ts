import { z } from 'zod';
import { branches, concerns, eq, isUniqueViolation, type DbOrTx } from '@mmgc/db';
import { recordAudit } from './audit';
import { ConflictError, NotFoundError, parseInput } from './errors';
import { assertCan, type Actor } from './permissions';

const branchCreate = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,10}$/, 'Use 2–10 letters or digits, like HO or CBE1'),
  name: z.string().trim().min(2, 'Enter the branch name').max(80),
  address: z.string().trim().max(300).default(''),
});
const branchUpdate = z.object({
  name: z.string().trim().min(2, 'Enter the branch name').max(80),
  address: z.string().trim().max(300),
  active: z.boolean(),
});
const concernCreate = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z]{2,6}$/, 'Use 2–6 letters, like GRC'),
  name: z.string().trim().min(2, 'Enter the concern name').max(80),
});
const concernUpdate = z.object({ name: z.string().trim().min(2).max(80), active: z.boolean() });

export async function listBranches(db: DbOrTx, f: { activeOnly?: boolean } = {}) {
  return db.select().from(branches).where(f.activeOnly ? eq(branches.active, true) : undefined).orderBy(branches.code);
}

export async function listConcerns(db: DbOrTx, f: { activeOnly?: boolean } = {}) {
  return db.select().from(concerns).where(f.activeOnly ? eq(concerns.active, true) : undefined).orderBy(concerns.code);
}

async function insertUnique<T>(fn: () => Promise<T>, message: string): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError(message);
    throw e;
  }
}

export async function createBranch(db: DbOrTx, actor: Actor, input: unknown): Promise<{ id: string }> {
  assertCan(actor, 'admin.org.manage');
  const data = parseInput(branchCreate, input);
  return insertUnique(
    () => db.transaction(async (tx) => {
      const [row] = await tx.insert(branches).values(data).returning({ id: branches.id });
      await recordAudit(tx, { actorStaffId: actor.staffId, ip: actor.ip, action: 'branch.created', entityType: 'branch', entityId: row!.id, after: data });
      return { id: row!.id };
    }),
    `Branch code ${data.code} is already used.`,
  );
}

export async function updateBranch(db: DbOrTx, actor: Actor, id: string, input: unknown): Promise<void> {
  assertCan(actor, 'admin.org.manage');
  const data = parseInput(branchUpdate, input);
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(branches).where(eq(branches.id, id));
    if (!before) throw new NotFoundError('This branch was not found.');
    await tx.update(branches).set(data).where(eq(branches.id, id));
    await recordAudit(tx, { actorStaffId: actor.staffId, ip: actor.ip, action: 'branch.updated', entityType: 'branch', entityId: id, before, after: data });
  });
}

export async function createConcern(db: DbOrTx, actor: Actor, input: unknown): Promise<{ id: string }> {
  assertCan(actor, 'admin.org.manage');
  const data = parseInput(concernCreate, input);
  return insertUnique(
    () => db.transaction(async (tx) => {
      const [row] = await tx.insert(concerns).values(data).returning({ id: concerns.id });
      await recordAudit(tx, { actorStaffId: actor.staffId, ip: actor.ip, action: 'concern.created', entityType: 'concern', entityId: row!.id, after: data });
      return { id: row!.id };
    }),
    `Concern code ${data.code} is already used.`,
  );
}

export async function updateConcern(db: DbOrTx, actor: Actor, id: string, input: unknown): Promise<void> {
  assertCan(actor, 'admin.org.manage');
  const data = parseInput(concernUpdate, input);
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(concerns).where(eq(concerns.id, id));
    if (!before) throw new NotFoundError('This concern was not found.');
    await tx.update(concerns).set(data).where(eq(concerns.id, id));
    await recordAudit(tx, { actorStaffId: actor.staffId, ip: actor.ip, action: 'concern.updated', entityType: 'concern', entityId: id, before, after: data });
  });
}
