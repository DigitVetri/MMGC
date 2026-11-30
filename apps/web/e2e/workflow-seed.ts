// Track C E2E data: a customer with a USED appraisal by a dedicated appraiser of record, raised as a gold-loan request
// by Operations through the real service (the journey UI is track F's).
import { randomUUID } from 'node:crypto';
import { appraisals, branches, createDb, customers, eq, staff, staffRoles } from '@mmgc/db';
import { E2E_DATABASE_URL, E2E_ENCRYPTION_KEY, E2E_LOOKUP_KEY } from './env';
import { E2E } from './fixtures';

export interface SeededRequest { requestId: string; ref: string; customerName: string }

export async function seedGoldLoanRequest(amountPaise = '10000000'): Promise<SeededRequest> {
  process.env.APP_ENCRYPTION_KEY ??= E2E_ENCRYPTION_KEY;
  process.env.APP_LOOKUP_KEY ??= E2E_LOOKUP_KEY;
  const { raiseRequest } = await import('@mmgc/workflow');
  const { db, pool } = createDb(E2E_DATABASE_URL, { max: 1 });
  try {
    const [ho] = await db.select().from(branches).where(eq(branches.code, 'HO'));
    const [ops] = await db.select().from(staff).where(eq(staff.mobile, E2E.operations.mobile));
    const tag = randomUUID().replace(/\D/g, '').slice(0, 6).padEnd(6, '0');
    // The appraiser of record is not one of the E2E sign-in users, so the Appraiser user may check the request.
    const [valuer] = await db.insert(staff).values({
      name: `Valuer ${tag}`, mobile: `7${tag}${tag.slice(0, 3)}`, pinHash: 'x', branchId: ho!.id, department: 'APPRAISAL', active: false,
    }).returning();
    await db.insert(staffRoles).values({ staffId: valuer!.id, role: 'APPRAISER' });
    const customerName = `Workflow Customer ${tag}`;
    const [c] = await db.insert(customers).values({ cid: `CID8${tag}`, branchId: ho!.id, fullName: customerName, nameNormalised: customerName.toLowerCase() }).returning();
    const [a] = await db.insert(appraisals).values({ customerId: c!.id, branchId: ho!.id, appraiserStaffId: valuer!.id }).returning();
    await db.update(appraisals).set({
      status: 'COMPLETED', completedAt: new Date(), rateDate: '2026-11-28', valuation: {}, eligibility: {}, totalNetMg: 10_000, metalValuePaise: 1n,
    }).where(eq(appraisals.id, a!.id));
    await db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, a!.id));
    const data = {
      appraisalId: a!.id, concernId: randomUUID(), schemeId: randomUUID(), schemeVersion: 1, schemeChoiceReason: null, amountPaise,
      eligiblePaise: amountPaise, checklist: [],
    };
    const r = await raiseRequest(db, { staffId: ops!.id, roles: ['OPERATIONS'], branchId: ho!.id, ip: null }, {
      type: 'GOLD_LOAN', customerId: c!.id, amountPaise, appraisalId: a!.id, data,
    });
    return { requestId: r.requestId, ref: r.ref, customerName };
  } finally {
    await pool.end();
  }
}
