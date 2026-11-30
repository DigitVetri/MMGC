// T2 review fixes (t2-review-fixes.md): races, verified-QR integrity, candidate cap, reveal scope, dedupe limits,
// phone scrubbing, phone concurrency + versions, edit-time duplicate warnings, marketing consent, pinned audit snapshot.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { and, auditLog, customerEvents, customerPhones, customers, eq, kycSecrets } from '@mmgc/db';
import { ConflictError, NotFoundError, StaleEditError, getSetting, lookupHash, type Actor } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import {
  DuplicateCustomerError, MARKETING_CONSENT_VERSION, addCustomerPhone, findDuplicateCandidates, getCustomer,
  listKycMasked, registerCustomer, revealKycSecret, scrubPhones, setMarketingConsent, updateCustomer, updateCustomerPhone,
} from './customers';
import { nextCid } from './cid';

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
const word = () => Array.from({ length: 7 }, () => LETTERS[Math.floor(Math.random() * 26)]).join('');
let seq = 0;
const mobile = () => `97${String(10_000_000 + ++seq).padStart(8, '0')}`;
const dumpJson = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x));
const base = (over: Record<string, unknown> = {}) => ({
  fullName: `${word()} ${word()}`, dob: '1981-02-03', address: '7 Temple Road', phones: [{ phone: mobile(), isPrimary: true, whatsapp: false }], ...over,
});

let t: TestDb;
let ops: TestStaff;
let compliance: TestStaff;
beforeAll(async () => {
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  compliance = await makeStaff(t.db, { roles: ['COMPLIANCE'] });
});
afterAll(async () => { await t.drop(); });

describe('registration races and candidate coverage', () => {
  it('two simultaneous registrations of the same phone: exactly one is refused as a duplicate', async () => {
    const phone = mobile();
    const input = () => base({ phones: [{ phone, isPrimary: true, whatsapp: false }] });
    const results = await Promise.allSettled([registerCustomer(t.db, ops.actor, input()), registerCustomer(t.db, ops.actor, input())]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(DuplicateCustomerError);
  });

  it('the override must cover every candidate, even beyond the first 20 shown', async () => {
    const phone = mobile();
    for (let i = 0; i < 25; i++) {
      const [c] = await t.db.insert(customers).values({
        cid: await nextCid(t.db), branchId: ops.actor.branchId, fullName: `${word()} ${word()}`, nameNormalised: word(),
      }).returning();
      await t.db.insert(customerPhones).values({ customerId: c!.id, phone, phoneHash: lookupHash('PHONE', phone), isPrimary: true });
    }
    const all = await findDuplicateCandidates(t.db, ops.actor, { fullName: 'x', phones: [phone] });
    expect(all).toHaveLength(25);
    const input = base({ phones: [{ phone, isPrimary: true, whatsapp: false }] });
    const first20 = all.slice(0, 20).map((c) => c.customerId);
    const err = await registerCustomer(t.db, ops.actor, { ...input, duplicateOverride: { reason: 'Shop phone used by many', candidateIds: first20 } })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DuplicateCustomerError);
    expect((err as DuplicateCustomerError).candidates).toHaveLength(25);
    await registerCustomer(t.db, ops.actor, { ...input, duplicateOverride: { reason: 'Shop phone used by many', candidateIds: all.map((c) => c.customerId) } });
  });
});

describe('a verified QR stays truthful after edits', () => {
  it('editing date of birth, Aadhaar name or last 4 on a VERIFIED record downgrades it and flags it', async () => {
    const r = await registerCustomer(t.db, ops.actor, base({ aadhaarLast4: '1212', aadhaarName: 'QR NAME', aadhaarQr: { status: 'VERIFIED', scannedAt: new Date() } }));
    await updateCustomer(t.db, ops.actor, r.customerId, { nickname: 'Anna' }, 1);
    expect((await getCustomer(t.db, ops.actor, r.customerId))).toMatchObject({ aadhaarQrStatus: 'VERIFIED', riskFlags: [] });
    await updateCustomer(t.db, ops.actor, r.customerId, { dob: '1981-02-04' }, 2);
    const d = await getCustomer(t.db, ops.actor, r.customerId);
    expect(d).toMatchObject({ aadhaarQrStatus: 'UNVERIFIED', riskFlags: ['AADHAAR_UNVERIFIED'] });
    const events = await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, r.customerId));
    expect(events.find((e) => e.kind === 'RISK_FLAGS_CHANGED')!.summary).toMatchObject({ added: ['AADHAAR_UNVERIFIED'] });
  });
});

describe('reveal scope and limit message', () => {
  it('reveals only the current value; a superseded one is not found', async () => {
    const r = await registerCustomer(t.db, ops.actor, base({ pan: 'FFFPG1234U' }));
    const [old] = await listKycMasked(t.db, ops.actor, r.customerId);
    await updateCustomer(t.db, ops.actor, r.customerId, { pan: 'FFFPG1234V' }, 1);
    await expect(revealKycSecret(t.db, compliance.actor, { customerId: r.customerId, secretId: old!.id, reason: 'Old PAN check please' }))
      .rejects.toThrow(NotFoundError);
    const [cur] = await listKycMasked(t.db, ops.actor, r.customerId);
    expect((await revealKycSecret(t.db, compliance.actor, { customerId: r.customerId, secretId: cur!.id, reason: 'Current PAN check' })).secret).toBe('FFFPG1234V');
  });
});

describe('dedupe lookups', () => {
  it('are audited without values and limited per staff member per hour', async () => {
    const staff = await makeStaff(t.db, { roles: ['OPERATIONS'] });
    const phone = mobile();
    await findDuplicateCandidates(t.db, staff.actor, { fullName: 'Someone Here', phones: [phone], pan: 'GGGPH1234W' });
    const rows = await t.db.select().from(auditLog).where(and(eq(auditLog.actorStaffId, staff.id), eq(auditLog.action, 'customers.dedupe_lookup')));
    expect(rows).toHaveLength(1);
    const dump = dumpJson(rows);
    for (const v of [phone, 'GGGPH1234W', 'Someone']) expect(dump).not.toContain(v);
    const { dedupeChecksPerHour } = await getSetting(t.db, 'customers.limits');
    expect(dedupeChecksPerHour).toBe(60);
    for (let i = 1; i < dedupeChecksPerHour; i++) await findDuplicateCandidates(t.db, staff.actor, { fullName: 'x' });
    await expect(findDuplicateCandidates(t.db, staff.actor, { fullName: 'x' })).rejects.toThrow(/hour/);
  });
});

describe('phone numbers never reach free-text reasons', () => {
  it('scrubs mobiles from override and reveal reasons (audit, events and the stored reason)', async () => {
    expect(scrubPhones('call +91 98765-43210 or 09876543211, ref 12345')).toBe('call XXXXXX3210 or XXXXXX3211, ref 12345');
    const phone = mobile();
    const first = await registerCustomer(t.db, ops.actor, base({ phones: [{ phone, isPrimary: true, whatsapp: false }] }));
    const r = await registerCustomer(t.db, ops.actor, base({
      phones: [{ phone, isPrimary: true, whatsapp: false }],
      duplicateOverride: { reason: `Wife; her own number is ${'9123456780'}`, candidateIds: [first.customerId] },
    }));
    const [c] = await t.db.select().from(customers).where(eq(customers.id, r.customerId));
    const audits = await t.db.select().from(auditLog).where(eq(auditLog.entityId, r.customerId));
    const events = await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, r.customerId));
    expect(dumpJson([c, audits, events])).not.toContain('9123456780');
    expect(c!.duplicateOverrideReason).toBe('Wife; her own number is XXXXXX6780');
  });
});

describe('phone edits', () => {
  it('keep at most 5 numbers under concurrency, check the customer version and warn about duplicates', async () => {
    const r = await registerCustomer(t.db, ops.actor, base());
    const adds = await Promise.allSettled(Array.from({ length: 6 }, () => addCustomerPhone(t.db, ops.actor, r.customerId, { phone: mobile(), isPrimary: true, whatsapp: false })));
    expect(adds.filter((a) => a.status === 'fulfilled')).toHaveLength(4);
    const phones = await t.db.select().from(customerPhones).where(eq(customerPhones.customerId, r.customerId));
    expect(phones).toHaveLength(5);
    expect(phones.filter((p) => p.isPrimary)).toHaveLength(1);
    const d = await getCustomer(t.db, ops.actor, r.customerId);
    expect(d.version).toBe(5);
    const target = d.phones.find((p) => !p.isPrimary)!;
    await expect(updateCustomerPhone(t.db, ops.actor, target.id, { whatsapp: true }, 1)).rejects.toThrow(StaleEditError);
    await updateCustomerPhone(t.db, ops.actor, target.id, { whatsapp: true }, 5);
    // A number that belongs to another customer needs a confirmed override.
    const otherPhone = mobile();
    const other = await registerCustomer(t.db, ops.actor, base({ phones: [{ phone: otherPhone, isPrimary: true, whatsapp: false }] }));
    await expect(updateCustomerPhone(t.db, ops.actor, target.id, { phone: otherPhone })).rejects.toThrow(DuplicateCustomerError);
    await updateCustomerPhone(t.db, ops.actor, target.id, { phone: otherPhone, duplicateOverride: { reason: 'Brother shares it', candidateIds: [other.customerId] } });
    const after = await getCustomer(t.db, ops.actor, r.customerId);
    expect(after.riskFlags).toContain('DUPLICATE_OVERRIDDEN');
    const stillOurs = after.phones.find((p) => p.phone !== otherPhone)!.phone;
    await expect(addCustomerPhone(t.db, ops.actor, other.customerId, { phone: stillOurs, isPrimary: false, whatsapp: false }))
      .rejects.toThrow(DuplicateCustomerError);
  });

  it('a new PAN or Aadhaar that belongs to another customer needs an override on edit', async () => {
    const a = await registerCustomer(t.db, ops.actor, base({ pan: 'HHHPJ1234X' }));
    const b = await registerCustomer(t.db, ops.actor, base());
    await expect(updateCustomer(t.db, ops.actor, b.customerId, { pan: 'HHHPJ1234X' }, 1)).rejects.toThrow(DuplicateCustomerError);
    await updateCustomer(t.db, ops.actor, b.customerId, { pan: 'HHHPJ1234X', duplicateOverride: { reason: 'Data entry fixed later', candidateIds: [a.customerId] } }, 1);
    expect((await getCustomer(t.db, ops.actor, b.customerId)).riskFlags).toContain('DUPLICATE_OVERRIDDEN');
    // Unrelated edits do not re-warn.
    await updateCustomer(t.db, ops.actor, b.customerId, { nickname: 'B' }, 2);
  });
});

describe('marketing consent', () => {
  it('is on the timeline with the wording version, shown in the detail, and can be withdrawn', async () => {
    const r = await registerCustomer(t.db, ops.actor, base({ marketingOptIn: true }));
    const ev = (await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, r.customerId))).find((e) => e.kind === 'REGISTERED')!;
    expect(ev.summary).toMatchObject({ marketingOptIn: true, consentVersion: MARKETING_CONSENT_VERSION });
    expect((await getCustomer(t.db, ops.actor, r.customerId)).marketing).toMatchObject({ optIn: true, source: 'REGISTRATION' });
    await setMarketingConsent(t.db, ops.actor, r.customerId, { optIn: false, source: 'STAFF' });
    const d = await getCustomer(t.db, ops.actor, r.customerId);
    expect(d.marketing).toMatchObject({ optIn: false, source: 'STAFF' });
    const events = await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, r.customerId));
    expect(events.find((e) => e.kind === 'EDITED')!.summary).toMatchObject({ fields: ['marketingOptIn'], marketingOptIn: false });
    const audits = await t.db.select().from(auditLog).where(and(eq(auditLog.entityId, r.customerId), eq(auditLog.action, 'customer.marketingConsent')));
    expect(audits[0]!.after).toMatchObject({ marketingOptIn: false, source: 'STAFF', consentVersion: MARKETING_CONSENT_VERSION });
    const opsB2: Actor = { ...ops.actor, branchId: '00000000-0000-4000-8000-000000000000' };
    await expect(setMarketingConsent(t.db, opsB2, r.customerId, { optIn: true, source: 'STAFF' })).rejects.toThrow(NotFoundError);
  });
});

describe('reveal limit wording', () => {
  it('says the limit resets tomorrow, with no MD path', async () => {
    const officer = await makeStaff(t.db, { roles: ['COMPLIANCE'] });
    const r = await registerCustomer(t.db, ops.actor, base({ pan: 'JJJPK1234Y' }));
    const [s] = await listKycMasked(t.db, ops.actor, r.customerId);
    const input = { customerId: r.customerId, secretId: s!.id, reason: 'Sample audit check' };
    for (let i = 0; i < 20; i++) await revealKycSecret(t.db, officer.actor, input);
    const e = (await revealKycSecret(t.db, officer.actor, input).catch((x: unknown) => x)) as Error;
    expect(e).toBeInstanceOf(ConflictError);
    expect(e.message).toMatch(/resets tomorrow/);
    expect(e.message).not.toMatch(/MD/);
  });
});

describe('audit snapshot (pinned)', () => {
  it('customer.registered has exactly these keys and masked values', async () => {
    const phone = '9555512345';
    const r = await registerCustomer(t.db, ops.actor, {
      fullName: 'Pinned Snapshot', nickname: 'Pin', aadhaarName: 'PINNED SNAPSHOT', careOf: 'S/O X', dob: '1990-01-02', gender: 'FEMALE',
      address: '1 Pin Street', pincode: '641002', aadhaarLast4: '5555', aadhaarQr: { status: 'VERIFIED', scannedAt: new Date() },
      phones: [{ phone, isPrimary: true, whatsapp: true, aadhaarMatch: 'MATCH' }], pan: 'KKKPL1234Z', preferredLanguage: 'en', marketingOptIn: true,
    });
    const [a] = await t.db.select().from(auditLog).where(and(eq(auditLog.entityId, r.customerId), eq(auditLog.action, 'customer.registered')));
    expect(a!.after).toEqual({
      cid: r.cid, branchId: ops.actor.branchId, fullName: 'Pinned Snapshot', nickname: 'Pin', nameOnId: 'PINNED SNAPSHOT', careOf: 'S/O X',
      dob: '1990-01-02', gender: 'FEMALE', address: '1 Pin Street', pincode: '641002', idLast4: '5555', qrStatus: 'VERIFIED',
      preferredLanguage: 'en', referralPartnerId: null, riskFlags: [],
      phones: [{ phone: 'XXXXXX2345', isPrimary: true, whatsapp: true, mobileCheck: 'MATCH' }],
      kyc: [{ kind: 'PAN', last4: '234Z' }],
      marketingOptIn: true, consentVersion: MARKETING_CONSENT_VERSION,
    });
    const [secret] = await t.db.select().from(kycSecrets).where(eq(kycSecrets.customerId, r.customerId));
    expect(dumpJson(a)).not.toContain(secret!.ciphertext);
  });
});
