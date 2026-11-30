import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import {
  auditLog, branches, concerns, customerEvents, customerPhones, customers, eq, kycSecrets, loanEvents, loans,
} from '@mmgc/db';
import { ConflictError, ForbiddenError, NotFoundError, StaleEditError, ValidationError, getSetting, lookupHash, type Actor } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import {
  DuplicateCustomerError, addCustomerPhone, customerLoanSummaries, findDuplicateCandidates, getCustomer,
  listCustomers, listKycMasked, maskNameToInitials, maskPhone, registerCustomer, revealKycSecret, updateCustomer, updateCustomerPhone,
} from './customers';
import { testImportBatch } from './test-fixtures';

// Verhoeff check digit so tests can make as many valid (synthetic) Aadhaar numbers as they need.
const D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];
const INV = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9];
function aadhaar(prefix11: string): string {
  let c = 0;
  const rev = prefix11.split('').reverse();
  for (let i = 0; i < rev.length; i++) c = D[c]![P[(i + 1) % 8]![Number(rev[i])]!]!;
  return prefix11 + INV[c];
}

/** JSON of DB rows (audit seq is a bigint). */
const dumpJson = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x));

let seq = 0;
/** A fresh valid mobile per call so tests never collide on duplicates by accident. */
const mobile = () => `98${String(10_000_000 + ++seq).padStart(8, '0')}`;

let t: TestDb;
let ops: TestStaff;
let opsB2: Actor;
let md: TestStaff;
let compliance: TestStaff;
let collector: TestStaff;
let b2Id: string;

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
/** Random letters, so generated names never look alike to the duplicate check by accident. */
const word = () => Array.from({ length: 7 }, () => LETTERS[Math.floor(Math.random() * 26)]).join('');

function base(over: Record<string, unknown> = {}) {
  return {
    fullName: `${word()} ${word()}`,
    dob: '1980-05-17',
    gender: 'MALE',
    address: '12 Gandhi Street, Coimbatore',
    pincode: '641001',
    phones: [{ phone: mobile(), isPrimary: true, whatsapp: true }],
    preferredLanguage: 'ta',
    ...over,
  };
}

beforeAll(async () => {
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  md = await makeStaff(t.db, { roles: ['MD'] });
  compliance = await makeStaff(t.db, { roles: ['COMPLIANCE'] });
  collector = await makeStaff(t.db, { roles: ['COLLECTION'] });
  const [b2] = await t.db.insert(branches).values({ code: 'B2', name: 'Tiruppur' }).returning();
  b2Id = b2!.id;
  const opsB2Staff = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  opsB2 = { ...opsB2Staff.actor, branchId: b2Id };
});
afterAll(async () => { await t.drop(); });

describe('registerCustomer', () => {
  it('assigns a CID, stores phones with hashes, vault secrets, events and a masked audit row', async () => {
    const phone = mobile();
    const aadhaarNo = aadhaar('23412341111');
    const r = await registerCustomer(t.db, ops.actor, base({
      fullName: 'Kumar Ramasamy',
      aadhaarName: 'R Kumar',
      careOf: 'S/O Ramasamy',
      aadhaarNumber: aadhaarNo,
      aadhaarQr: { status: 'VERIFIED', scannedAt: new Date('2026-11-28T05:00:00Z') },
      phones: [{ phone: `+91 ${phone}`, isPrimary: true, whatsapp: true, aadhaarMatch: 'MATCH' }],
      pan: 'abcpk1234f',
      bankAccount: { accountNumber: '123456789012', ifsc: 'sbin0001234', bankName: 'SBI' },
    }));
    expect(r.cid).toMatch(/^CID\d{4,}$/);
    const [c] = await t.db.select().from(customers).where(eq(customers.id, r.customerId));
    expect(c).toMatchObject({
      cid: r.cid, branchId: ops.actor.branchId, fullName: 'Kumar Ramasamy', nameNormalised: 'kumar ramasamy', aadhaarLast4: aadhaarNo.slice(-4),
      aadhaarQrStatus: 'VERIFIED', source: 'NATIVE', riskFlags: [], version: 1, createdBy: ops.id,
    });
    expect(c!.aadhaarQrScannedAt).toEqual(new Date('2026-11-28T05:00:00Z'));
    const phones = await t.db.select().from(customerPhones).where(eq(customerPhones.customerId, r.customerId));
    expect(phones).toHaveLength(1);
    expect(phones[0]).toMatchObject({ phone, phoneHash: lookupHash('PHONE', phone), isPrimary: true, whatsapp: true, aadhaarMatch: 'MATCH' });
    const secrets = await t.db.select().from(kycSecrets).where(eq(kycSecrets.customerId, r.customerId));
    expect(secrets.map((s) => s.kind).sort()).toEqual(['AADHAAR', 'BANK_ACCOUNT', 'PAN']);
    const events = await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, r.customerId));
    expect(events.map((e) => e.kind).sort()).toEqual(['KYC_STORED', 'KYC_STORED', 'KYC_STORED', 'REGISTERED']);
    const audits = await t.db.select().from(auditLog).where(eq(auditLog.entityId, r.customerId));
    expect(audits.map((a) => a.action)).toEqual(['customer.registered']);
    // No full Aadhaar / PAN / account / phone anywhere in audit or timeline.
    const dump = dumpJson([audits, events]);
    for (const secret of [aadhaarNo, 'ABCPK1234F', '123456789012', phone]) expect(dump).not.toContain(secret);
    expect(dump).toContain(`XXXXXX${phone.slice(-4)}`);
  });

  it('flags AADHAAR_UNVERIFIED when the QR did not verify, and when details were typed without a QR', async () => {
    const a = await registerCustomer(t.db, ops.actor, base({ aadhaarLast4: '4321', aadhaarQr: { status: 'UNVERIFIED', scannedAt: new Date() } }));
    const b = await registerCustomer(t.db, ops.actor, base({ aadhaarLast4: '4322' }));
    const rows = await t.db.select().from(customers);
    const ca = rows.find((r) => r.id === a.customerId)!;
    const cb = rows.find((r) => r.id === b.customerId)!;
    expect(ca.aadhaarQrStatus).toBe('UNVERIFIED');
    expect(ca.riskFlags).toEqual(['AADHAAR_UNVERIFIED']);
    expect(cb.aadhaarQrStatus).toBe('NOT_SCANNED');
    expect(cb.riskFlags).toEqual(['AADHAAR_UNVERIFIED']);
  });

  it('validates the input with one message per field', async () => {
    const bad = async (over: Record<string, unknown>) => {
      try {
        await registerCustomer(t.db, ops.actor, base(over));
      } catch (e) {
        expect(e).toBeInstanceOf(ValidationError);
        return (e as ValidationError).fieldErrors;
      }
      throw new Error('expected a ValidationError');
    };
    expect(await bad({ fullName: ' ' })).toHaveProperty('fullName');
    expect(await bad({ phones: [] })).toHaveProperty('phones');
    expect(await bad({ phones: [{ phone: '12345', isPrimary: true, whatsapp: false }] })).toHaveProperty(['phones.0.phone']);
    expect(await bad({ phones: [{ phone: mobile(), isPrimary: true, whatsapp: false }, { phone: mobile(), isPrimary: true, whatsapp: false }] }))
      .toHaveProperty('phones');
    const same = mobile();
    expect(await bad({ phones: [{ phone: same, isPrimary: true, whatsapp: false }, { phone: same, isPrimary: false, whatsapp: false }] }))
      .toHaveProperty('phones');
    expect(await bad({ aadhaarNumber: '234123412345' })).toHaveProperty('aadhaarNumber');
    expect(await bad({ aadhaarNumber: aadhaar('23412342222'), aadhaarLast4: '0000' })).toHaveProperty('aadhaarLast4');
    expect(await bad({ pan: 'ABC' })).toHaveProperty('pan');
    expect(await bad({ bankAccount: { accountNumber: '1234567890', ifsc: 'BAD' } })).toHaveProperty(['bankAccount.ifsc']);
    expect(await bad({ bankAccount: { accountNumber: '12', ifsc: 'SBIN0001234' } })).toHaveProperty(['bankAccount.accountNumber']);
    expect(await bad({ dob: '2999-01-01' })).toHaveProperty('dob');
    expect(await bad({ pincode: '012345' })).toHaveProperty('pincode');
    expect(await bad({ address: '' })).toHaveProperty('address');
  });

  it('makes the first phone primary when none is marked', async () => {
    const r = await registerCustomer(t.db, ops.actor, base({ phones: [{ phone: mobile(), isPrimary: false, whatsapp: false }, { phone: mobile(), isPrimary: false, whatsapp: true }] }));
    const phones = await t.db.select().from(customerPhones).where(eq(customerPhones.customerId, r.customerId));
    expect(phones.filter((p) => p.isPrimary)).toHaveLength(1);
  });

  it('keeps branch staff in their own branch; all-branch roles may choose', async () => {
    await expect(registerCustomer(t.db, ops.actor, base({ branchId: b2Id }))).rejects.toThrow(ForbiddenError);
    const r = await registerCustomer(t.db, md.actor, base({ branchId: b2Id }));
    const [c] = await t.db.select().from(customers).where(eq(customers.id, r.customerId));
    expect(c!.branchId).toBe(b2Id);
    const own = await registerCustomer(t.db, opsB2, base());
    const [o] = await t.db.select().from(customers).where(eq(customers.id, own.customerId));
    expect(o!.branchId).toBe(b2Id);
  });

  it('needs customers.create', async () => {
    await expect(registerCustomer(t.db, collector.actor, base())).rejects.toThrow(ForbiddenError);
    await expect(registerCustomer(t.db, compliance.actor, base())).rejects.toThrow(ForbiddenError);
  });

  it('refuses a possible duplicate until staff confirm a different person with a reason (audited, flagged)', async () => {
    const phone = mobile();
    const first = await registerCustomer(t.db, ops.actor, base({ fullName: 'Lakshmi Narayanan', phones: [{ phone, isPrimary: true, whatsapp: false }] }));
    const again = base({ fullName: 'Laxmi Narayanan', phones: [{ phone, isPrimary: true, whatsapp: false }] });
    const err = await registerCustomer(t.db, ops.actor, again).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DuplicateCustomerError);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as DuplicateCustomerError).candidates.map((c) => c.customerId)).toContain(first.customerId);
    await expect(registerCustomer(t.db, ops.actor, { ...again, duplicateOverride: { reason: 'x', candidateIds: [first.customerId] } }))
      .rejects.toThrow(ValidationError);
    // Override must cover every candidate found at save time.
    await expect(registerCustomer(t.db, ops.actor, { ...again, duplicateOverride: { reason: 'Different person, same family phone', candidateIds: [] } }))
      .rejects.toThrow(DuplicateCustomerError);
    const ok = await registerCustomer(t.db, ops.actor, {
      ...again, duplicateOverride: { reason: 'Different person, same family phone', candidateIds: [first.customerId] },
    });
    const [c] = await t.db.select().from(customers).where(eq(customers.id, ok.customerId));
    expect(c!.riskFlags).toContain('DUPLICATE_OVERRIDDEN');
    expect(c!.duplicateOverrideReason).toBe('Different person, same family phone');
    const events = await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, ok.customerId));
    expect(events.map((e) => e.kind)).toContain('DEDUPE_OVERRIDDEN');
    const [audit] = await t.db.select().from(auditLog).where(eq(auditLog.entityId, ok.customerId));
    expect(audit!.reason).toBe('Different person, same family phone');
    expect(JSON.stringify(audit!.after)).toContain(first.cid);
  });

  it('records marketing consent only when the customer said yes (source REGISTRATION)', async () => {
    const no = await registerCustomer(t.db, ops.actor, base());
    const yes = await registerCustomer(t.db, ops.actor, base({ marketingOptIn: true }));
    const rows = await t.db.select().from(customers);
    expect(rows.find((r) => r.id === no.customerId)).toMatchObject({ marketingOptIn: false, marketingOptInAt: null, marketingOptInSource: null });
    const y = rows.find((r) => r.id === yes.customerId)!;
    expect(y).toMatchObject({ marketingOptIn: true, marketingOptInSource: 'REGISTRATION' });
    expect(y.marketingOptInAt).toBeInstanceOf(Date);
    const [audit] = await t.db.select().from(auditLog).where(eq(auditLog.entityId, yes.customerId));
    expect(audit!.after).toMatchObject({ marketingOptIn: true });
  });

  it('continues CIDs from the counter', async () => {
    const a = await registerCustomer(t.db, ops.actor, base());
    const b = await registerCustomer(t.db, ops.actor, base());
    expect(Number(b.cid.slice(3))).toBe(Number(a.cid.slice(3)) + 1);
  });
});

describe('findDuplicateCandidates', () => {
  let target: { customerId: string; cid: string };
  let targetPhone: string;
  const aNo = aadhaar('56781234999');
  beforeAll(async () => {
    targetPhone = mobile();
    target = await registerCustomer(t.db, opsB2, base({
      fullName: 'Selvi Murugan', dob: '1975-01-02', aadhaarNumber: aNo, pan: 'BBBPM1234Q',
      phones: [{ phone: targetPhone, isPrimary: true, whatsapp: false }],
    }));
  });
  const find = (over: Record<string, unknown>, actor: Actor = ops.actor) =>
    findDuplicateCandidates(t.db, actor, { fullName: 'Nobody Similar', ...over });

  it('matches by phone hash, PAN hash, full Aadhaar hash, Aadhaar last 4 + DOB, and similar name + DOB', async () => {
    const reasons = async (over: Record<string, unknown>) => (await find(over)).find((c) => c.customerId === target.customerId)?.reasons ?? [];
    expect(await reasons({ phones: [targetPhone] })).toEqual(['SAME_PHONE']);
    expect(await reasons({ pan: 'bbbpm1234q' })).toEqual(['SAME_PAN']);
    expect(await reasons({ aadhaarNumber: aNo })).toEqual(expect.arrayContaining(['SAME_AADHAAR']));
    expect(await reasons({ aadhaarLast4: aNo.slice(-4), dob: '1975-01-02' })).toEqual(['SAME_AADHAAR_LAST4_DOB']);
    expect(await reasons({ aadhaarLast4: aNo.slice(-4), dob: '1975-01-03' })).toEqual([]);
    expect(await reasons({ fullName: 'Smt. Selvi Murugan', dob: '1975-01-02' })).toEqual(['SIMILAR_NAME_DOB']);
    expect(await reasons({ fullName: 'Selvi Murugan', dob: '1990-01-02' })).toEqual([]);
    expect(await reasons({ fullName: 'Rajesh Kannan', dob: '1975-01-02' })).toEqual([]);
  });

  it('looks across branches, masking names outside the actor scope to initials', async () => {
    const [own] = await find({ phones: [targetPhone] }, opsB2);
    expect(own).toMatchObject({ cid: target.cid, fullName: 'Selvi Murugan', sameBranch: true });
    const [other] = await find({ phones: [targetPhone] }, ops.actor);
    expect(other).toMatchObject({ cid: target.cid, fullName: 'S. M.', sameBranch: false });
    const [forMd] = await find({ phones: [targetPhone] }, md.actor);
    expect(forMd).toMatchObject({ fullName: 'Selvi Murugan', sameBranch: false });
  });

  it('returns the name score, skips the excluded customer, and needs customers.create', async () => {
    const [c] = await find({ fullName: 'Selvi Murugan', phones: [targetPhone] });
    expect(c!.nameScore).toBe(1);
    expect(await find({ phones: [targetPhone], excludeCustomerId: target.customerId })).toEqual([]);
    await expect(find({ phones: [targetPhone] }, collector.actor)).rejects.toThrow(ForbiddenError);
  });
});

describe('getCustomer / listKycMasked', () => {
  it('returns the detail with phones and masked vault rows, by uuid or CID, within scope', async () => {
    const aNo = aadhaar('77778888123');
    const r = await registerCustomer(t.db, ops.actor, base({ fullName: 'Detail Person', aadhaarNumber: aNo, pan: 'CCCPD1234R' }));
    const d = await getCustomer(t.db, ops.actor, r.cid.toLowerCase());
    expect(d).toMatchObject({
      id: r.customerId, cid: r.cid, fullName: 'Detail Person', aadhaarLast4: aNo.slice(-4), aadhaarMasked: `XXXX XXXX ${aNo.slice(-4)}`,
      aadhaarQrStatus: 'NOT_SCANNED', riskFlags: ['AADHAAR_UNVERIFIED'], source: 'NATIVE', version: 1, referralPartner: null,
    });
    expect(d.branchName).toBeTruthy();
    expect(d.phones).toHaveLength(1);
    expect(d.kyc.map((k) => k.masked).sort()).toEqual([`XXXX XXXX ${aNo.slice(-4)}`, 'XXXXXX234R']);
    expect((await getCustomer(t.db, compliance.actor, r.customerId)).id).toBe(r.customerId);
    await expect(getCustomer(t.db, opsB2, r.cid)).rejects.toThrow(NotFoundError);
    const masked = await listKycMasked(t.db, ops.actor, r.customerId);
    expect(masked).toHaveLength(2);
    expect(JSON.stringify(masked)).not.toContain(aNo);
    await expect(listKycMasked(t.db, opsB2, r.customerId)).rejects.toThrow(NotFoundError);
  });
});

describe('updateCustomer', () => {
  it('saves changes with optimistic versioning, a masked before/after audit and an EDITED event', async () => {
    const r = await registerCustomer(t.db, ops.actor, base({ fullName: 'Edit Me', aadhaarLast4: '1111' }));
    await updateCustomer(t.db, ops.actor, r.customerId, { fullName: 'Edited Person', address: 'New address 5', pan: 'DDDPE1234S' }, 1);
    const d = await getCustomer(t.db, ops.actor, r.customerId);
    expect(d).toMatchObject({ fullName: 'Edited Person', address: 'New address 5', version: 2 });
    expect(d.kyc.map((k) => k.kind)).toEqual(['PAN']);
    const audits = await t.db.select().from(auditLog).where(eq(auditLog.entityId, r.customerId));
    const upd = audits.find((a) => a.action === 'customer.updated')!;
    expect(upd.before).toMatchObject({ fullName: 'Edit Me' });
    expect(upd.after).toMatchObject({ fullName: 'Edited Person' });
    expect(dumpJson(upd)).not.toContain('DDDPE1234S');
    const events = await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, r.customerId));
    expect(events.map((e) => e.kind)).toEqual(expect.arrayContaining(['EDITED', 'KYC_STORED']));
    await expect(updateCustomer(t.db, ops.actor, r.customerId, { fullName: 'Late edit' }, 1)).rejects.toThrow(StaleEditError);
  });

  it('keeps Aadhaar last 4 consistent with the vault and updates the full number', async () => {
    const aNo = aadhaar('33334444555');
    const r = await registerCustomer(t.db, ops.actor, base({ aadhaarNumber: aNo }));
    await expect(updateCustomer(t.db, ops.actor, r.customerId, { aadhaarLast4: '9999' }, 1)).rejects.toThrow(ValidationError);
    const next = aadhaar('33334444666');
    await updateCustomer(t.db, ops.actor, r.customerId, { aadhaarNumber: next }, 1);
    const d = await getCustomer(t.db, ops.actor, r.customerId);
    expect(d.aadhaarLast4).toBe(next.slice(-4));
    expect(d.kyc.filter((k) => k.kind === 'AADHAAR')).toHaveLength(1);
  });

  it('is branch-scoped and needs customers.edit', async () => {
    const r = await registerCustomer(t.db, ops.actor, base());
    await expect(updateCustomer(t.db, opsB2, r.customerId, { fullName: 'Nope' }, 1)).rejects.toThrow(NotFoundError);
    await expect(updateCustomer(t.db, collector.actor, r.customerId, { fullName: 'Nope' }, 1)).rejects.toThrow(ForbiddenError);
    await updateCustomer(t.db, compliance.actor, r.customerId, { nickname: 'Kumar anna' }, 1);
    await expect(updateCustomer(t.db, ops.actor, r.customerId, { fullName: '' }, 2)).rejects.toThrow(ValidationError);
  });
});

describe('phones', () => {
  it('adds a phone (moving primary), refuses a duplicate on the same customer, and updates with a new hash', async () => {
    const first = mobile();
    const r = await registerCustomer(t.db, ops.actor, base({ phones: [{ phone: first, isPrimary: true, whatsapp: false }] }));
    const second = mobile();
    const { id } = await addCustomerPhone(t.db, ops.actor, r.customerId, { phone: second, isPrimary: true, whatsapp: true, label: 'Son' });
    let d = await getCustomer(t.db, ops.actor, r.customerId);
    expect(d.phones.find((p) => p.isPrimary)!.phone).toBe(second);
    await expect(addCustomerPhone(t.db, ops.actor, r.customerId, { phone: first, isPrimary: false, whatsapp: false })).rejects.toThrow(ConflictError);
    await expect(updateCustomerPhone(t.db, ops.actor, id, { isPrimary: false })).rejects.toThrow(ValidationError);
    const third = mobile();
    await updateCustomerPhone(t.db, ops.actor, id, { phone: third });
    const [row] = await t.db.select().from(customerPhones).where(eq(customerPhones.id, id));
    expect(row).toMatchObject({ phone: third, phoneHash: lookupHash('PHONE', third), aadhaarMatch: 'UNCHECKED', isPrimary: true });
    d = await getCustomer(t.db, ops.actor, r.customerId);
    const firstRow = d.phones.find((p) => p.phone === first)!;
    await updateCustomerPhone(t.db, ops.actor, firstRow.id, { isPrimary: true });
    d = await getCustomer(t.db, ops.actor, r.customerId);
    expect(d.phones.filter((p) => p.isPrimary).map((p) => p.phone)).toEqual([first]);
    await expect(updateCustomerPhone(t.db, opsB2, id, { whatsapp: false })).rejects.toThrow(NotFoundError);
    const events = await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, r.customerId));
    expect(events.map((e) => e.kind)).toEqual(expect.arrayContaining(['PHONE_ADDED', 'PHONE_CHANGED']));
    expect(JSON.stringify(events)).not.toContain(third);
  });
});

describe('listCustomers', () => {
  let db2: TestDb;
  let staffA: TestStaff;
  let a: Actor;
  let b2: Actor;
  let phoneOfMeena: string;
  beforeAll(async () => {
    db2 = await createTestDb();
    staffA = await makeStaff(db2.db, { roles: ['OPERATIONS'] });
    a = staffA.actor;
    const [br] = await db2.db.insert(branches).values({ code: 'B2', name: 'Tiruppur' }).returning();
    b2 = { ...(await makeStaff(db2.db, { roles: ['OPERATIONS'] })).actor, branchId: br!.id };
    phoneOfMeena = mobile();
    for (const name of ['Arun Kumar', 'Bala Subramani', 'Chitra Devi', 'Meena Sundar', 'Dinesh Raj']) {
      await registerCustomer(db2.db, a, base({ fullName: name, phones: [{ phone: name.startsWith('Meena') ? phoneOfMeena : mobile(), isPrimary: true, whatsapp: false }] }));
    }
    await registerCustomer(db2.db, b2, base({ fullName: 'Other Branch' }));
  });
  afterAll(async () => { await db2.drop(); });

  it('pages and sorts on the server within the branch scope', async () => {
    const p1 = await listCustomers(db2.db, a, { pageSize: 2, page: 1, sort: { id: 'name', desc: false } });
    expect(p1.total).toBe(5);
    expect(p1.rows.map((r) => r.fullName)).toEqual(['Arun Kumar', 'Bala Subramani']);
    const p3 = await listCustomers(db2.db, a, { pageSize: 2, page: 3, sort: { id: 'name', desc: false } });
    expect(p3.rows.map((r) => r.fullName)).toEqual(['Meena Sundar']);
    const byCid = await listCustomers(db2.db, a, { sort: { id: 'cid', desc: true } });
    expect(byCid.rows[0]!.cid > byCid.rows[4]!.cid).toBe(true);
    expect(byCid.rows[0]).toMatchObject({ branchName: expect.any(String), aadhaarMasked: null, riskFlags: ['AADHAAR_UNVERIFIED'] });
    expect(byCid.rows[0]!.primaryPhone).toMatch(/^[6-9]\d{9}$/);
    const all = await listCustomers(db2.db, { ...a, roles: ['MD'] }, {});
    expect(all.total).toBe(6);
    // A branch filter outside the actor's scope never widens it.
    expect((await listCustomers(db2.db, a, { branchId: b2.branchId })).total).toBe(5);
    expect((await listCustomers(db2.db, { ...a, roles: ['MD'] }, { branchId: b2.branchId })).total).toBe(1);
    expect((await listCustomers(db2.db, a, { pageSize: 999 })).pageSize).toBe(200);
  });

  it('searches by name, nickname, CID and phone hash', async () => {
    expect((await listCustomers(db2.db, a, { q: 'meena' })).rows.map((r) => r.fullName)).toEqual(['Meena Sundar']);
    expect((await listCustomers(db2.db, a, { q: 'sundar' })).total).toBe(1);
    const cid = (await listCustomers(db2.db, a, { q: 'chitra' })).rows[0]!.cid;
    expect((await listCustomers(db2.db, a, { q: cid.toLowerCase() })).rows.map((r) => r.cid)).toEqual([cid]);
    expect((await listCustomers(db2.db, a, { phone: phoneOfMeena })).rows.map((r) => r.fullName)).toEqual(['Meena Sundar']);
    expect((await listCustomers(db2.db, a, { phone: `+91 ${phoneOfMeena}` })).total).toBe(1);
    expect((await listCustomers(db2.db, a, { q: 'other branch' })).total).toBe(0);
    expect((await listCustomers(db2.db, a, { q: '%' })).total).toBe(0);
    await expect(listCustomers(db2.db, a, { phone: '12' })).rejects.toThrow(ValidationError);
  });

  it('needs customers.view', async () => {
    const it = await makeStaff(db2.db, { roles: ['IT_ADMIN'] });
    await expect(listCustomers(db2.db, it.actor, {})).rejects.toThrow(ForbiddenError);
  });
});

describe('customerLoanSummaries', () => {
  it('counts loans and sums the outstanding from loan events, within scope', async () => {
    const r = await registerCustomer(t.db, ops.actor, base());
    const [concern] = await t.db.insert(concerns).values({ code: 'GRC', name: 'GRC' }).onConflictDoNothing().returning();
    const concernId = concern?.id ?? (await t.db.select().from(concerns))[0]!.id;
    // Imported loans (an OPENING_BALANCE event); native loans are booked by the payout check since Stage 3a.
    const importBatchId = await testImportBatch(t.db);
    const [l1] = await t.db.insert(loans).values({ customerId: r.customerId, concernId, type: 'GOLD', subHead: 'GRC 1', principalPaise: 100_000_00n, source: 'IMPORT', importBatchId }).returning();
    const [l2] = await t.db.insert(loans).values({ customerId: r.customerId, concernId, type: 'BIKE', subHead: 'GRC 2', principalPaise: 50_000_00n, source: 'IMPORT', importBatchId, status: 'CLOSED' }).returning();
    await t.db.insert(loanEvents).values([
      { loanId: l1!.id, seq: 1, kind: 'OPENING_BALANCE', eventDate: '2026-11-01', principalPaise: 80_000_00n, interestPaise: 1_234_56n, payload: { monthsDue: 1, lastPaidDate: null, lastPaidPaise: null } },
      { loanId: l2!.id, seq: 1, kind: 'OPENING_BALANCE', eventDate: '2026-11-01', principalPaise: 0n, interestPaise: 0n, payload: { monthsDue: 0, lastPaidDate: null, lastPaidPaise: null } },
    ]);
    const s = await customerLoanSummaries(t.db, ops.actor, [r.customerId]);
    expect(s.get(r.customerId)).toEqual({ loans: 2, openLoans: 1, outstandingPaise: 81_234_56n, unreadableLoans: 0 });
    expect((await customerLoanSummaries(t.db, opsB2, [r.customerId])).get(r.customerId)).toBeUndefined();
    expect((await customerLoanSummaries(t.db, ops.actor, [])).size).toBe(0);
  });
});

describe('revealKycSecret', () => {
  it('is Compliance-only, needs a reason, audits without the value and adds a timeline event', async () => {
    const aNo = aadhaar('99998888777');
    const r = await registerCustomer(t.db, ops.actor, base({ aadhaarNumber: aNo }));
    const [secret] = await listKycMasked(t.db, ops.actor, r.customerId);
    const input = { customerId: r.customerId, secretId: secret!.id, reason: 'Bank asked to confirm the KYC' };
    await expect(revealKycSecret(t.db, ops.actor, input)).rejects.toThrow(ForbiddenError);
    await expect(revealKycSecret(t.db, md.actor, input)).rejects.toThrow(ForbiddenError);
    await expect(revealKycSecret(t.db, compliance.actor, { ...input, reason: ' ' })).rejects.toThrow(ValidationError);
    await expect(revealKycSecret(t.db, compliance.actor, { ...input, customerId: (await registerCustomer(t.db, ops.actor, base())).customerId }))
      .rejects.toThrow(NotFoundError);
    expect(await revealKycSecret(t.db, compliance.actor, input)).toEqual({ secret: aNo });
    const audits = await t.db.select().from(auditLog).where(eq(auditLog.entityId, r.customerId));
    const reveal = audits.find((a) => a.action === 'kyc.revealed')!;
    expect(reveal).toMatchObject({ actorStaffId: compliance.id, reason: 'Bank asked to confirm the KYC', entityType: 'customer' });
    expect(reveal.after).toMatchObject({ kind: 'AADHAAR', last4: aNo.slice(-4) });
    expect(dumpJson(audits)).not.toContain(aNo);
    const events = await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, r.customerId));
    expect(events.map((e) => e.kind)).toContain('KYC_REVEALED');
  });

  it('limits each officer to the MD\'s daily number of reveals (20 by default)', async () => {
    const { revealsPerDay } = await getSetting(t.db, 'customers.limits');
    expect(revealsPerDay).toBe(20);
    const officer = await makeStaff(t.db, { roles: ['COMPLIANCE'] });
    const r = await registerCustomer(t.db, ops.actor, base({ pan: 'EEEPF1234T' }));
    const [secret] = await listKycMasked(t.db, ops.actor, r.customerId);
    const input = { customerId: r.customerId, secretId: secret!.id, reason: 'Routine KYC audit sample' };
    for (let i = 0; i < revealsPerDay; i++) await revealKycSecret(t.db, officer.actor, input);
    await expect(revealKycSecret(t.db, officer.actor, input)).rejects.toThrow(/limit/);
  });
});

describe('masking helpers', () => {
  it('masks phones and names', () => {
    expect(maskPhone('9876543210')).toBe('XXXXXX3210');
    expect(maskNameToInitials('Selvi  Murugan')).toBe('S. M.');
    expect(maskNameToInitials('குமார் ராமசாமி')).toBe('கு. ரா.');
  });
});
