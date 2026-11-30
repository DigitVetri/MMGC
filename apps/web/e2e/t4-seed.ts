// T4 E2E data: customers and loans inserted directly (T2 registration and T5 import are separate tracks).
// Idempotent: safe for every viewport project to call. Rows are inserted directly; the CID counter is not moved.
import { createHash } from 'node:crypto';
import { branches, concerns, createDb, customerPhones, customers, eq, importBatches, loanEvents, loans, staff } from '@mmgc/db';
import { E2E_DATABASE_URL, E2E_ENCRYPTION_KEY, E2E_LOOKUP_KEY } from './env';
import { E2E } from './fixtures';

/** Track-unique high CIDs and an uncommon phone, so other tracks' seeds (which start at CID0001) never collide. */
export const T4 = {
  cid: 'CID9401',
  name: 'Kumar Selvam',
  otherBranchCid: 'CID9402',
  otherBranchName: 'Selvi Bala',
  phone: '6000094011',
} as const;

export async function seedT4(): Promise<void> {
  process.env.APP_ENCRYPTION_KEY ??= E2E_ENCRYPTION_KEY;
  process.env.APP_LOOKUP_KEY ??= E2E_LOOKUP_KEY;
  const { lookupHash } = await import('@mmgc/platform');
  const { db, pool } = createDb(E2E_DATABASE_URL, { max: 1 });
  try {
    const [existing] = await db.select({ name: customers.fullName, sno: customers.legacySno }).from(customers).where(eq(customers.cid, T4.cid));
    if (existing) {
      // Already seeded by an earlier project in this run — but only if it is really T4's row.
      if (existing.name !== T4.name || existing.sno !== 'T4-12') throw new Error(`${T4.cid} exists but is not the T4 seed customer; pick another CID.`);
      const [other] = await db.select({ name: customers.fullName }).from(customers).where(eq(customers.cid, T4.otherBranchCid));
      if (other && other.name !== T4.otherBranchName) throw new Error(`${T4.otherBranchCid} exists but is not the T4 seed customer; pick another CID.`);
      return;
    }
    const [ho] = await db.select().from(branches).where(eq(branches.code, 'HO'));
    const [b2] = await db.select().from(branches).where(eq(branches.code, 'B2'));
    const [grc] = await db.select().from(concerns).where(eq(concerns.code, 'GRC'));
    const [max] = await db.select().from(concerns).where(eq(concerns.code, 'MAX'));
    const [ops] = await db.select().from(staff).where(eq(staff.mobile, E2E.operations.mobile));
    const [c] = await db.insert(customers).values({
      cid: T4.cid, legacySno: 'T4-12', branchId: ho!.id, fullName: T4.name, nameNormalised: 'kumar selvam', aadhaarLast4: '2346',
      riskFlags: ['AADHAAR_UNVERIFIED'], aadhaarQrStatus: 'UNVERIFIED',
    }).onConflictDoNothing().returning();
    if (!c) return;
    await db.insert(customerPhones).values({ customerId: c.id, phone: T4.phone, phoneHash: lookupHash('PHONE', T4.phone), isPrimary: true, whatsapp: true });
    const [b2Row] = await db.insert(customers).values({ cid: T4.otherBranchCid, branchId: b2!.id, fullName: T4.otherBranchName, nameNormalised: 'selvi bala' })
      .onConflictDoNothing().returning({ id: customers.id });
    if (!b2Row) {
      const [other] = await db.select({ name: customers.fullName }).from(customers).where(eq(customers.cid, T4.otherBranchCid));
      if (other?.name !== T4.otherBranchName) throw new Error(`${T4.otherBranchCid} exists but is not the T4 seed customer; pick another CID.`);
    }
    // Imported loans (an OPENING_BALANCE event), as Stage 2's loans are: since Stage 3a a NATIVE loan is booked by the
    // payout check under a bookable scheme. One committed import batch for T4's rows.
    const [batch] = await db.insert(importBatches).values({
      fileName: 't4-seed.xlsx', fileSha256: createHash('sha256').update('t4-seed').digest('hex'), s3Key: 'imports/t4-seed.xlsx',
      mime: 'application/octet-stream', sizeBytes: 1, status: 'COMMITTED', uploadedBy: ops!.id, acceptedBy: ops!.id, acceptedAt: new Date(),
      committedBy: ops!.id, committedAt: new Date(),
    }).returning();
    const add = async (o: { concernId: string; type: 'GOLD' | 'BIKE'; subHead: string; sno: string; principal: bigint; pp: bigint; pi: bigint; vehicleNo?: string }) => {
      const [l] = await db.insert(loans).values({
        customerId: c.id, concernId: o.concernId, type: o.type, subHead: o.subHead, legacySno: o.sno, principalPaise: o.principal, source: 'IMPORT',
        importBatchId: batch!.id,
        roiBpsPerMonth: 200, loanDate: '2025-04-01', followByStaffId: ops!.id, vehicleNo: o.vehicleNo ?? null,
      }).returning();
      await db.insert(loanEvents).values({
        loanId: l!.id, seq: 1, kind: 'OPENING_BALANCE', eventDate: '2026-11-01', principalPaise: o.pp, interestPaise: o.pi,
        payload: { monthsDue: 2, lastPaidDate: '2026-09-15', lastPaidPaise: '150000' },
      });
    };
    await add({ concernId: grc!.id, type: 'GOLD', subHead: 'GRC 5970', sno: '12', principal: 10_000_000n, pp: 8_000_000n, pi: 120_050n });
    await add({ concernId: grc!.id, type: 'GOLD', subHead: 'GRC 5971', sno: '13', principal: 5_000_000n, pp: 5_000_000n, pi: 0n });
    await add({ concernId: max!.id, type: 'BIKE', subHead: 'MAX578', sno: '14', principal: 6_000_000n, pp: 2_500_000n, pi: 30_000n, vehicleNo: 'TN38AB1234' });
  } finally {
    await pool.end();
  }
}
