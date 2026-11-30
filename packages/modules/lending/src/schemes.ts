import { z } from 'zod';
import {
  concerns, desc, eq, isUniqueViolation, schemeVersions, schemes, staff, type DbOrTx,
} from '@mmgc/db';
import { LOAN_TYPES, schemeConfigFor, type LoanType, type SchemeConfig } from '@mmgc/domain';
import {
  ConflictError, NotFoundError, StaleEditError, ValidationError, assertCan, getSetting, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';

export interface SchemeSummary {
  id: string;
  code: string;
  name: string;
  concernId: string;
  concernCode: string;
  loanType: LoanType;
  active: boolean;
  version: number;
  config: SchemeConfig;
}

const baseSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,20}$/, 'Use 2–20 capital letters, digits or dashes'),
  name: z.string().trim().min(2, 'Enter the scheme name').max(80),
  concernId: z.uuid('Pick a concern'),
  loanType: z.enum(LOAN_TYPES, 'Pick a loan type'),
});

async function validateConfig(db: DbOrTx, loanType: LoanType, config: unknown): Promise<SchemeConfig> {
  const parsed = parseInput(schemeConfigFor(loanType), config);
  const purities = new Set((await getSetting(db, 'gold.purities')).map((p) => String(p.ppt)));
  const unknown = Object.keys(parsed.loanPerGramPaise).filter((k) => !purities.has(k));
  if (unknown.length) {
    throw new ValidationError(`Purity ${unknown.join(', ')} is not in the purity list. Add it in Settings first.`, {
      loanPerGramPaise: 'Use only purities from Settings',
    });
  }
  return parsed;
}

export async function listSchemes(db: DbOrTx): Promise<SchemeSummary[]> {
  const rows = await db
    .select({ s: schemes, concernCode: concerns.code })
    .from(schemes)
    .innerJoin(concerns, eq(concerns.id, schemes.concernId))
    .orderBy(schemes.code);
  const latest = await db
    .selectDistinctOn([schemeVersions.schemeId], { schemeId: schemeVersions.schemeId, version: schemeVersions.version, config: schemeVersions.config })
    .from(schemeVersions)
    .orderBy(schemeVersions.schemeId, desc(schemeVersions.version));
  const byId = new Map(latest.map((v) => [v.schemeId, v]));
  return rows.map(({ s, concernCode }) => {
    const v = byId.get(s.id);
    return {
      id: s.id, code: s.code, name: s.name, concernId: s.concernId, concernCode, loanType: s.loanType,
      active: s.active, version: v?.version ?? 0, config: v?.config as SchemeConfig,
    };
  });
}

export async function getScheme(db: DbOrTx, id: string) {
  const summary = (await listSchemes(db)).find((s) => s.id === id);
  if (!summary) throw new NotFoundError('This scheme was not found.');
  const versions = await db
    .select({ version: schemeVersions.version, config: schemeVersions.config, createdAt: schemeVersions.createdAt, createdByName: staff.name })
    .from(schemeVersions)
    .leftJoin(staff, eq(staff.id, schemeVersions.createdBy))
    .where(eq(schemeVersions.schemeId, id))
    .orderBy(desc(schemeVersions.version));
  return { ...summary, versions };
}

export async function createScheme(
  db: DbOrTx,
  actor: Actor,
  input: { code: unknown; name: unknown; concernId: unknown; loanType: unknown; config: unknown },
): Promise<{ schemeId: string; version: 1 }> {
  assertCan(actor, 'schemes.manage');
  const base = parseInput(baseSchema, input);
  const config = await validateConfig(db, base.loanType, input.config);
  try {
    return await db.transaction(async (tx) => {
      const [concern] = await tx.select({ id: concerns.id }).from(concerns).where(eq(concerns.id, base.concernId));
      if (!concern) throw new ValidationError('Pick a concern', { concernId: 'Pick a concern' });
      const [s] = await tx.insert(schemes).values(base).returning({ id: schemes.id });
      await tx.insert(schemeVersions).values({ schemeId: s!.id, version: 1, config, createdBy: actor.staffId });
      await recordAudit(tx, { actorStaffId: actor.staffId, action: 'scheme.created', entityType: 'scheme', entityId: s!.id, after: { ...base, config }, ip: actor.ip });
      return { schemeId: s!.id, version: 1 as const };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError(`Scheme code ${base.code} is already used.`);
    throw e;
  }
}

/**
 * Appends a new version. Pass `expectedVersion` (the version the editor was showing) to refuse the save
 * with a ConflictError if someone else added a version in the meantime.
 */
export async function addSchemeVersion(
  db: DbOrTx,
  actor: Actor,
  schemeId: string,
  config: unknown,
  expectedVersion?: number,
): Promise<{ version: number }> {
  assertCan(actor, 'schemes.manage');
  const [s] = await db.select().from(schemes).where(eq(schemes.id, schemeId));
  if (!s) throw new NotFoundError('This scheme was not found.');
  const parsed = await validateConfig(db, s.loanType, config);
  try {
    return await db.transaction(async (tx) => {
      const [cur] = await tx.select().from(schemeVersions).where(eq(schemeVersions.schemeId, schemeId)).orderBy(desc(schemeVersions.version)).limit(1);
      if (expectedVersion !== undefined && (cur?.version ?? 0) !== expectedVersion) throw new StaleEditError();
      const version = (cur?.version ?? 0) + 1;
      await tx.insert(schemeVersions).values({ schemeId, version, config: parsed, createdBy: actor.staffId });
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'scheme.version_added', entityType: 'scheme', entityId: schemeId, before: cur?.config, after: parsed, ip: actor.ip,
      });
      return { version };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('Someone else just changed this scheme. Reload and try again.');
    throw e;
  }
}

export async function setSchemeActive(db: DbOrTx, actor: Actor, schemeId: string, active: boolean): Promise<void> {
  assertCan(actor, 'schemes.manage');
  await db.transaction(async (tx) => {
    const updated = await tx.update(schemes).set({ active }).where(eq(schemes.id, schemeId)).returning({ id: schemes.id });
    if (updated.length === 0) throw new NotFoundError('This scheme was not found.');
    await recordAudit(tx, { actorStaffId: actor.staffId, action: active ? 'scheme.activated' : 'scheme.deactivated', entityType: 'scheme', entityId: schemeId, ip: actor.ip });
  });
}
