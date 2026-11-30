// Stage 2 final review I1/I2: one duplicate-check budget and audit for every path that shows candidates, the same gate
// for every way a PAN, bank account or phone enters, and the decision-30-Nov settings that replace constants.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { and, auditLog, customerEvents, customerPhones, customers, eq, kycSecrets, sql } from '@mmgc/db';
import { ConflictError, ValidationError, updateSetting } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { DuplicateCustomerError, addCustomerPhone, findDuplicateCandidates, listKycMasked, registerCustomer, updateCustomer, updateCustomerPhone } from './customers';
import { lockIdentityVault, storeKycSecret } from './vault';

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
const word = () => Array.from({ length: 7 }, () => LETTERS[Math.floor(Math.random() * 26)]).join('');
let seq = 0;
const mobile = () => `96${String(20_000_000 + ++seq).padStart(8, '0')}`;
const base = (over: Record<string, unknown> = {}) => ({
  fullName: `${word()} ${word()}`, dob: '1979-04-05', address: '3 Mill Road', phones: [{ phone: mobile(), isPrimary: true, whatsapp: false }], ...over,
});
const LIMITS = { revealsPerDay: 20, dedupeChecksPerHour: 60, phonesPerCustomer: 5, aiReadsPerHour: 30 };

let t: TestDb;
let ops: TestStaff;
let md: TestStaff;
const lookups = async (staffId: string) =>
  t.db.select().from(auditLog).where(and(eq(auditLog.actorStaffId, staffId), eq(auditLog.action, 'customers.dedupe_lookup')));
async function withLimits(over: Partial<typeof LIMITS>, run: () => Promise<void>) {
  await updateSetting(t.db, md.actor, 'customers.limits', { ...LIMITS, ...over });
  try { await run(); } finally { await updateSetting(t.db, md.actor, 'customers.limits', LIMITS); }
}

beforeAll(async () => {
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  md = await makeStaff(t.db, { roles: ['MD'] });
});
afterAll(async () => { await t.drop(); });

describe('one duplicate-check budget for every path that shows candidates (I1)', () => {
  it('a save that stops at the duplicate gate is audited like a lookup (path + count only), even though the save rolled back', async () => {
    const staff = await makeStaff(t.db, { roles: ['OPERATIONS'] });
    const phone = mobile();
    await registerCustomer(t.db, ops.actor, base({ phones: [{ phone, isPrimary: true, whatsapp: false }] }));
    const err = await registerCustomer(t.db, staff.actor, base({ phones: [{ phone, isPrimary: true, whatsapp: false }] })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DuplicateCustomerError);
    const [row] = await lookups(staff.id);
    expect(row!.after).toEqual({ via: 'REGISTER', candidates: 1 });
    expect(JSON.stringify(row!.after)).not.toContain(phone);
  });

  it('registration, edits and phone changes share the hourly limit with the duplicate check; past it no candidates are shown', async () => {
    const staff = await makeStaff(t.db, { roles: ['OPERATIONS'] });
    const phone = mobile();
    const owner = await registerCustomer(t.db, ops.actor, base({ phones: [{ phone, isPrimary: true, whatsapp: false }] }));
    const mine = await registerCustomer(t.db, staff.actor, base());
    await withLimits({ dedupeChecksPerHour: 3 }, async () => {
      await findDuplicateCandidates(t.db, staff.actor, { fullName: 'x' });
      await expect(registerCustomer(t.db, staff.actor, base({ phones: [{ phone, isPrimary: true, whatsapp: false }] }))).rejects.toThrow(DuplicateCustomerError);
      await expect(addCustomerPhone(t.db, staff.actor, mine.customerId, { phone, isPrimary: false, whatsapp: false })).rejects.toThrow(DuplicateCustomerError);
      // The budget is spent: the next probe is refused without naming anyone, whatever the path.
      for (const probe of [
        () => registerCustomer(t.db, staff.actor, base({ phones: [{ phone, isPrimary: true, whatsapp: false }] })),
        () => addCustomerPhone(t.db, staff.actor, mine.customerId, { phone, isPrimary: false, whatsapp: false }),
        () => findDuplicateCandidates(t.db, staff.actor, { fullName: 'x' }),
      ]) {
        const e = await probe().catch((x: unknown) => x);
        expect(e).toBeInstanceOf(ConflictError);
        expect(e).not.toBeInstanceOf(DuplicateCustomerError);
        expect((e as Error).message).toMatch(/3 times in the last hour/);
      }
    });
    expect((await lookups(staff.id)).map((r) => (r.after as { via: string }).via).sort()).toEqual(['CHECK', 'PHONE', 'REGISTER']);
    expect(owner.cid).toMatch(/^CID/);
  });

  it('an edit (details or a changed phone) that meets a duplicate is audited with its path', async () => {
    const staff = await makeStaff(t.db, { roles: ['OPERATIONS'] });
    const phone = mobile();
    await registerCustomer(t.db, ops.actor, base({ phones: [{ phone, isPrimary: true, whatsapp: false }], pan: 'JJJPK1234L' }));
    const mine = await registerCustomer(t.db, staff.actor, base());
    await expect(updateCustomer(t.db, staff.actor, mine.customerId, { pan: 'JJJPK1234L' }, 1)).rejects.toThrow(DuplicateCustomerError);
    const [p] = await t.db.select().from(customers).where(eq(customers.id, mine.customerId));
    const [own] = await t.db.select().from(customerPhones).where(eq(customerPhones.customerId, mine.customerId));
    await expect(updateCustomerPhone(t.db, staff.actor, own!.id, { phone }, p!.version)).rejects.toThrow(DuplicateCustomerError);
    expect((await lookups(staff.id)).map((r) => (r.after as { via: string }).via).sort()).toEqual(['EDIT', 'PHONE']);
  });
});

describe('the same gate for a bank account on every path (I2)', () => {
  it('a bank account already on file for another customer needs the "different person" override', async () => {
    const account = { accountNumber: `5500${String(1_000_000 + ++seq)}`, ifsc: 'SBIN0001234' };
    const first = await registerCustomer(t.db, ops.actor, base({ bankAccount: account }));
    const err = await registerCustomer(t.db, ops.actor, base({ bankAccount: account })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DuplicateCustomerError);
    expect((err as DuplicateCustomerError).candidates).toEqual([expect.objectContaining({ customerId: first.customerId, reasons: ['SAME_BANK_ACCOUNT'] })]);
    const ok = await registerCustomer(t.db, ops.actor, base({ bankAccount: account, duplicateOverride: { reason: 'Joint account with his wife', candidateIds: [first.customerId] } }));
    const [c] = await t.db.select().from(customers).where(eq(customers.id, ok.customerId));
    expect(c!.riskFlags).toContain('DUPLICATE_OVERRIDDEN');
    const other = await registerCustomer(t.db, ops.actor, base());
    await expect(updateCustomer(t.db, ops.actor, other.customerId, { bankAccount: account }, 1)).rejects.toThrow(DuplicateCustomerError);
  });
});

describe('decision Q5: the customer’s own UPI ids are kept in the vault like bank accounts', () => {
  it('saved encrypted with a lookup hash, shown masked, audited without the id, several allowed; the same id on another customer needs the override', async () => {
    const name = `${word()}.${seq++}`;
    const upi = `${name}9876543210@OKAxis`;
    const c = await registerCustomer(t.db, ops.actor, base({ upiId: upi }));
    const [row] = await t.db.select().from(kycSecrets).where(and(eq(kycSecrets.customerId, c.customerId), eq(kycSecrets.kind, 'UPI_ID')));
    expect(row).toMatchObject({ last4: '3210', upiHandle: 'okaxis', supersededAt: null });
    expect(row!.ciphertext.startsWith('v2.')).toBe(true);
    expect(row!.ciphertext).not.toContain('9876543210');
    expect((await listKycMasked(t.db, ops.actor, c.customerId)).find((k) => k.kind === 'UPI_ID')).toMatchObject({ masked: '••3210@okaxis' });
    // A second UPI id adds to the first (like bank accounts); the same id again (any case) is not stored twice.
    await updateCustomer(t.db, ops.actor, c.customerId, { upiId: `${name}@ybl` }, 1);
    await updateCustomer(t.db, ops.actor, c.customerId, { upiId: upi.toUpperCase() }, 2);
    const current = await t.db.select().from(kycSecrets).where(and(eq(kycSecrets.customerId, c.customerId), eq(kycSecrets.kind, 'UPI_ID')));
    expect(current.map((r) => r.upiHandle).sort()).toEqual(['okaxis', 'ybl']);
    // The change is audited and on the timeline, never with the full id.
    const audits = await t.db.select().from(auditLog).where(and(eq(auditLog.entityId, c.customerId), eq(auditLog.action, 'customer.updated')));
    expect(audits.length).toBeGreaterThan(0);
    expect(JSON.stringify(audits.map((a) => a.after))).not.toContain(name);
    const events = await t.db.select().from(customerEvents).where(and(eq(customerEvents.customerId, c.customerId), eq(customerEvents.kind, 'KYC_STORED')));
    expect(events.map((e) => e.summary)).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'UPI_ID' })]));
    expect(JSON.stringify(events.map((e) => e.summary))).not.toContain(name);
    // Duplicate rule as for a bank account.
    const err = await registerCustomer(t.db, ops.actor, base({ upiId: upi })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DuplicateCustomerError);
    expect((err as DuplicateCustomerError).candidates).toEqual([expect.objectContaining({ customerId: c.customerId, reasons: ['SAME_UPI_ID'] })]);
    // A malformed id is refused with a field message.
    await expect(updateCustomer(t.db, ops.actor, c.customerId, { upiId: 'not a upi' }, 3)).rejects.toThrow(ValidationError);
  });
});

describe('settings that replaced constants (decision 30 Nov)', () => {
  it('numbers per customer follow customers.limits.phonesPerCustomer', async () => {
    await withLimits({ phonesPerCustomer: 2 }, async () => {
      const three = [mobile(), mobile(), mobile()].map((phone, i) => ({ phone, isPrimary: i === 0, whatsapp: false }));
      await expect(registerCustomer(t.db, ops.actor, base({ phones: three }))).rejects.toThrow(ValidationError);
      const r = await registerCustomer(t.db, ops.actor, base({ phones: three.slice(0, 2) }));
      await expect(addCustomerPhone(t.db, ops.actor, r.customerId, { phone: mobile(), isPrimary: false, whatsapp: false })).rejects.toThrow(/at most 2 numbers/);
    });
  });
  it('a new customer gets the MD\'s default language when none is chosen', async () => {
    await updateSetting(t.db, md.actor, 'customers.defaultLanguage', 'en');
    try {
      const r = await registerCustomer(t.db, ops.actor, base());
      const [c] = await t.db.select().from(customers).where(eq(customers.id, r.customerId));
      expect(c!.preferredLanguage).toBe('en');
      const chosen = await registerCustomer(t.db, ops.actor, base({ preferredLanguage: 'ta' }));
      const [d] = await t.db.select().from(customers).where(eq(customers.id, chosen.customerId));
      expect(d!.preferredLanguage).toBe('ta');
    } finally {
      await updateSetting(t.db, md.actor, 'customers.defaultLanguage', 'ta');
    }
  });
});

describe('a risk flag set while details are being edited is never lost (minor 1)', () => {
  it('the edit waits for the concurrent flag change and keeps it', async () => {
    const r = await registerCustomer(t.db, ops.actor, base({ aadhaarLast4: '1313', aadhaarName: 'QR NAME', aadhaarQr: { status: 'VERIFIED', scannedAt: new Date() } }));
    let release!: () => void;
    let flagged = false;
    const other = t.db.transaction(async (tx) => {
      await tx.execute(sql`update customers set risk_flags = array_append(risk_flags, 'NAME_MISMATCH') where id = ${r.customerId}`);
      flagged = true;
      await new Promise<void>((res) => { release = res; });
    });
    while (!flagged) await new Promise((res) => setTimeout(res, 5));
    // Changing the DOB of a QR-verified record adds AADHAAR_UNVERIFIED (the whole array is written).
    const edit = updateCustomer(t.db, ops.actor, r.customerId, { dob: '1979-04-06' }, 1);
    await new Promise((res) => setTimeout(res, 100));
    release();
    await other;
    await edit;
    const [c] = await t.db.select().from(customers).where(eq(customers.id, r.customerId));
    expect([...c!.riskFlags].sort()).toEqual(['AADHAAR_UNVERIFIED', 'NAME_MISMATCH']);
  });
});

describe('Compliance clears IMPORTED_UNCHECKED after review (I7, decision 30 Nov)', () => {
  it('needs customers.review (Compliance) and a reason; audited and on the timeline; only on a flagged customer', async () => {
    const { clearImportedUnchecked } = await import('./customers');
    const { customerEvents } = await import('@mmgc/db');
    const { ForbiddenError } = await import('@mmgc/platform');
    const compliance = await makeStaff(t.db, { roles: ['COMPLIANCE'] });
    const [c] = await t.db.insert(customers).values({
      cid: 'CID9601', branchId: ops.actor.branchId, fullName: 'Old Book', nameNormalised: 'old book', riskFlags: ['IMPORTED_UNCHECKED', 'AADHAAR_UNVERIFIED'],
    }).returning();
    await expect(clearImportedUnchecked(t.db, ops.actor, c!.id, { reason: 'Checked the old ledger' })).rejects.toThrow(ForbiddenError);
    await expect(clearImportedUnchecked(t.db, md.actor, c!.id, { reason: 'Checked the old ledger' })).rejects.toThrow(ForbiddenError);
    await expect(clearImportedUnchecked(t.db, compliance.actor, c!.id, { reason: 'ok' })).rejects.toThrow(ValidationError);
    await clearImportedUnchecked(t.db, compliance.actor, c!.id, { reason: 'Checked the old ledger and ID copies' });
    const [after] = await t.db.select().from(customers).where(eq(customers.id, c!.id));
    expect(after!.riskFlags).toEqual(['AADHAAR_UNVERIFIED']);
    const [audit] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'customer.riskFlagCleared'), eq(auditLog.entityId, c!.id)));
    expect(audit).toMatchObject({ actorStaffId: compliance.id, reason: 'Checked the old ledger and ID copies' });
    expect(audit!.after).toMatchObject({ cid: 'CID9601', removed: ['IMPORTED_UNCHECKED'] });
    const events = await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, c!.id));
    expect(events.map((e) => e.summary)).toContainEqual({ removed: ['IMPORTED_UNCHECKED'], reason: 'Checked the old ledger and ID copies' });
    await expect(clearImportedUnchecked(t.db, compliance.actor, c!.id, { reason: 'Checked the old ledger' })).rejects.toThrow(/not marked/);
  });
});

describe('flaggedCustomerLoanPolicy (I7): Stage 2 defines it, Stage 3a enforces it', () => {
  it('is UNSET until the MD chooses, then BLOCK or WARN', async () => {
    const { flaggedCustomerLoanPolicy } = await import('./customers');
    const fresh = await createTestDb();
    try {
      expect(await flaggedCustomerLoanPolicy(fresh.db)).toBe('UNSET');
      const boss = await makeStaff(fresh.db, { roles: ['MD'] });
      await updateSetting(fresh.db, boss.actor, 'customers.flaggedLoanPolicy', 'BLOCK');
      expect(await flaggedCustomerLoanPolicy(fresh.db)).toBe('BLOCK');
    } finally { await fresh.drop(); }
  });
});

describe('free text never keeps an Aadhaar or PAN number (minor 2)', () => {
  it('notes, complaint descriptions and resolutions, and override reasons are scrubbed when saved', async () => {
    const { addCustomerNote, openComplaint, updateComplaint } = await import('./relationships');
    const { customerNotes, complaints } = await import('@mmgc/db');
    const r = await registerCustomer(t.db, ops.actor, base());
    const AADHAAR = '2341 2341 2346';
    const PAN = 'ABCPE1234F';
    const note = await addCustomerNote(t.db, ops.actor, { customerId: r.customerId, body: `Aadhaar ${AADHAAR}, PAN ${PAN} seen` });
    const [n] = await t.db.select().from(customerNotes).where(eq(customerNotes.id, note.noteId));
    expect(n!.body).toBe('Aadhaar ***, PAN *** seen');
    const c = await openComplaint(t.db, ops.actor, { customerId: r.customerId, category: 'DOCUMENTS', description: `Wrong PAN ${PAN} on file`, dueDate: '2030-01-01' });
    await updateComplaint(t.db, ops.actor, c.id, { status: 'RESOLVED', resolution: `Corrected to ${AADHAAR}` }, 1);
    const [row] = await t.db.select().from(complaints).where(eq(complaints.id, c.id));
    expect(row!.description).toBe('Wrong PAN *** on file');
    expect(row!.resolution).toBe('Corrected to ***');
    const phone = mobile();
    const first = await registerCustomer(t.db, ops.actor, base({ phones: [{ phone, isPrimary: true, whatsapp: false }] }));
    const second = await registerCustomer(t.db, ops.actor, base({
      phones: [{ phone, isPrimary: true, whatsapp: false }], duplicateOverride: { reason: `Brother; his PAN is ${PAN}`, candidateIds: [first.customerId] },
    }));
    const [s] = await t.db.select().from(customers).where(eq(customers.id, second.customerId));
    expect(s!.duplicateOverrideReason).toBe('Brother; his PAN is ***');
  });
});

describe('a long import commit does not hold registrations for minutes (minor 6)', () => {
  it('a registration waiting on the CID counter gives up after 5 seconds with a plain message', async () => {
    const { counters } = await import('@mmgc/db');
    const { CID_COUNTER } = await import('./cid');
    let release!: () => void;
    let locked = false;
    const commit = t.db.transaction(async (tx) => {
      await tx.select().from(counters).where(eq(counters.name, CID_COUNTER)).for('update');
      locked = true;
      await new Promise<void>((r) => { release = r; });
    });
    while (!locked) await new Promise((r) => setTimeout(r, 5));
    const started = Date.now();
    try {
      await expect(registerCustomer(t.db, ops.actor, base())).rejects.toThrow('Another change is being saved; try again in a moment.');
      expect(Date.now() - started).toBeLessThan(9000);
    } finally {
      release();
      await commit;
    }
    // Afterwards registration works again (the timeout was only for that wait).
    await expect(registerCustomer(t.db, ops.actor, base())).resolves.toMatchObject({ cid: expect.stringMatching(/^CID/) });
  }, 20_000);
});

describe('m5: an identity number saved while an import commit checks its numbers', () => {
  it('an edit saving a PAN waits for the commit holding the identity vault, then sees the imported number', async () => {
    const holder = await registerCustomer(t.db, ops.actor, base());
    const editing = await registerCustomer(t.db, ops.actor, base());
    let release!: () => void;
    let locked = false;
    // Stands in for the import commit: exclusive identity-vault lock, then the imported number, not yet committed.
    const commit = t.db.transaction(async (tx) => {
      await lockIdentityVault(tx, 'COMMIT_CHECK');
      await storeKycSecret(tx, ops.actor, { customerId: holder.customerId, kind: 'PAN', value: 'KKKPL5678M' });
      locked = true;
      await new Promise<void>((r) => { release = r; });
    });
    while (!locked) await new Promise((r) => setTimeout(r, 5));
    let settled = false;
    const edit = updateCustomer(t.db, ops.actor, editing.customerId, { pan: 'KKKPL5678M' }, 1).finally(() => { settled = true; });
    edit.catch(() => undefined);
    await new Promise((r) => setTimeout(r, 400));
    expect(settled).toBe(false);
    release();
    await commit;
    await expect(edit).rejects.toThrow(DuplicateCustomerError);
  });
});
