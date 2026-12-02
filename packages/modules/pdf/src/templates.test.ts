import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, auditLog, documentTemplateVersions, eq } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { ConflictError, ForbiddenError, StaleEditError, ValidationError } from '@mmgc/platform';
import { makeStaff } from '@mmgc/platform/testing';
import { pdfText } from './pdf-text.test-util';
import {
  addTemplateVersion, agreementForBooking, currentTemplate, latestFinalTemplate, listTemplateVersions, loadBranding, previewTemplate, templateVersionById, validateTemplateBody,
} from './templates';

let t: TestDb;
let md: Awaited<ReturnType<typeof makeStaff>>;
let oh: Awaited<ReturnType<typeof makeStaff>>;
beforeAll(async () => {
  t = await createTestDb();
  md = await makeStaff(t.db, { roles: ['MD'], name: 'MD One' });
  oh = await makeStaff(t.db, { roles: ['OH'], name: 'Ops Head' });
});
afterAll(async () => { await t.drop(); });

const BODY = '## Agreement\n\nLoan {{loanNo}} for {{customerName}}, amount {{principal}}.\n\n{{schemeTerms}}\n\n{{jewelTable}}';

describe('placeholder validation', () => {
  it('accepts a body using only known placeholders that states the scheme terms', () => {
    expect(validateTemplateBody('LOAN_AGREEMENT', BODY)).toBe(BODY);
  });
  it('names unknown placeholders', () => {
    expect(() => validateTemplateBody('LOAN_AGREEMENT', `${BODY} {{customerPhone}} {{ foo }}`)).toThrow(ValidationError);
    try {
      validateTemplateBody('LOAN_AGREEMENT', `${BODY} {{customerPhone}}`);
    } catch (e) {
      expect((e as ValidationError).fieldErrors.body).toMatch(/\{\{customerPhone\}\}/);
    }
  });
  it('refuses stray braces', () => {
    expect(() => validateTemplateBody('LOAN_AGREEMENT', `${BODY} {{loanNo}`)).toThrow(/placeholder/);
  });
  it('the agreement must state the scheme terms', () => {
    expect(() => validateTemplateBody('LOAN_AGREEMENT', '## Agreement\n\nLoan {{loanNo}} for {{customerName}}.')).toThrow(ValidationError);
  });
  it('payout placeholders are not available in the agreement', () => {
    expect(() => validateTemplateBody('LOAN_AGREEMENT', `${BODY} {{payoutMode}}`)).toThrow(ValidationError);
  });
  it('slip and receipt layouts are fixed', () => {
    expect(() => validateTemplateBody('APPRAISAL_SLIP', BODY)).toThrow(ValidationError);
    expect(() => validateTemplateBody('PAYOUT_RECEIPT', BODY)).toThrow(ValidationError);
  });
});

describe('template versions', () => {
  it('the seeded DRAFT agreement v2 is current for English and the fallback for Tamil', async () => {
    const en = await currentTemplate(t.db, 'LOAN_AGREEMENT', 'en');
    expect(en).toMatchObject({ kind: 'LOAN_AGREEMENT', language: 'en', version: 2, isDraft: true });
    expect(en!.body).toContain('{{schemeTerms}}');
    expect((await currentTemplate(t.db, 'LOAN_AGREEMENT', 'ta'))!.id).toBe(en!.id);
    expect(await currentTemplate(t.db, 'PAYOUT_RECEIPT', 'en')).toBeNull();
    expect((await templateVersionById(t.db, en!.id))!.version).toBe(2);
    expect(await templateVersionById(t.db, '00000000-0000-4000-8000-000000000000')).toBeNull();
  });

  it('MD appends versions; stale editors and non-MDs are refused; audited', async () => {
    await expect(addTemplateVersion(t.db, oh.actor, { kind: 'LOAN_AGREEMENT', language: 'en', body: BODY, isDraft: true, expectedVersion: 2 }))
      .rejects.toThrow(ForbiddenError);
    await expect(addTemplateVersion(t.db, md.actor, { kind: 'LOAN_AGREEMENT', language: 'en', body: BODY, isDraft: true, expectedVersion: 1 }))
      .rejects.toThrow(StaleEditError);
    const r = await addTemplateVersion(t.db, md.actor, { kind: 'LOAN_AGREEMENT', language: 'en', body: BODY, isDraft: false, note: 'Lawyer text', expectedVersion: 2 });
    expect(r.version).toBe(3);
    const cur = await currentTemplate(t.db, 'LOAN_AGREEMENT', 'en');
    expect(cur).toMatchObject({ id: r.id, version: 3, isDraft: false, note: 'Lawyer text', createdByName: 'MD One' });
    const [a] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'template.version_added'), eq(auditLog.entityId, r.id)));
    expect(a).toBeDefined();
    expect(a!.after).toMatchObject({ kind: 'LOAN_AGREEMENT', language: 'en', version: 3, isDraft: false });
    expect(JSON.stringify(a!.after)).not.toContain('{{loanNo}}'); // the body lives in the append-only table, the audit has its hash
  });

  it('a Tamil version starts at 1 and becomes current for Tamil only', async () => {
    const body = '## ஒப்பந்தம்\n\nகடன் {{loanNo}} — {{customerName}} — {{principal}}.\n\n{{schemeTerms}}\n\n{{jewelTable}}';
    const r = await addTemplateVersion(t.db, md.actor, { kind: 'LOAN_AGREEMENT', language: 'ta', body, isDraft: true, expectedVersion: 0 });
    expect(r.version).toBe(1);
    expect((await currentTemplate(t.db, 'LOAN_AGREEMENT', 'ta'))!.id).toBe(r.id);
    expect((await currentTemplate(t.db, 'LOAN_AGREEMENT', 'en'))!.version).toBe(3);
  });

  it('refuses bad input with field messages', async () => {
    await expect(addTemplateVersion(t.db, md.actor, { kind: 'LOAN_AGREEMENT', language: 'en', body: 'short', isDraft: true, expectedVersion: 3 }))
      .rejects.toThrow(ValidationError);
    await expect(addTemplateVersion(t.db, md.actor, { kind: 'NOPE', language: 'en', body: BODY, isDraft: true, expectedVersion: 3 }))
      .rejects.toThrow(ValidationError);
  });

  it('two MDs saving at once: one wins, the other is told to reload', async () => {
    const md2 = await makeStaff(t.db, { roles: ['MD'], name: 'MD Two' });
    const input = { kind: 'LOAN_AGREEMENT', language: 'en', body: BODY, isDraft: true, expectedVersion: 3 };
    const results = await Promise.allSettled([addTemplateVersion(t.db, md.actor, input), addTemplateVersion(t.db, md2.actor, input)]);
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((x) => x.status === 'rejected') as PromiseRejectedResult;
    expect(failed.reason).toBeInstanceOf(ConflictError);
  });

  it('lists every version of a kind, newest first per language, in the customer-language order (templates.manage)', async () => {
    const rows = await listTemplateVersions(t.db, md.actor, 'LOAN_AGREEMENT');
    expect(rows.map((r) => `${r.language}${r.version}`)).toEqual(['ta1', 'en4', 'en3', 'en2', 'en1']);
    await expect(listTemplateVersions(t.db, oh.actor, 'LOAN_AGREEMENT')).rejects.toThrow(ForbiddenError);
  });

  it('versions are append-only at the database', async () => {
    await expect(t.db.update(documentTemplateVersions).set({ body: 'x'.repeat(30) }).where(eq(documentTemplateVersions.version, 1))).rejects.toThrow();
  });
});

describe('agreementForBooking: the version a new loan pins (security I-1)', () => {
  it('a newer DRAFT never replaces an approved FINAL: FINAL v3 + DRAFT v4 pins v3; a Tamil draft + English final pins the English final', async () => {
    const own = await createTestDb();
    try {
      const md2 = await makeStaff(own.db, { roles: ['MD'] });
      const add = (language: 'en' | 'ta', isDraft: boolean, expectedVersion: number) =>
        addTemplateVersion(own.db, md2.actor, { kind: 'LOAN_AGREEMENT', language, body: BODY, isDraft, expectedVersion });
      // Seeded: DRAFT v1, v2 (English). Decision Q4: no FINAL in any language → nothing (booking is refused).
      expect(await agreementForBooking(own.db, 'en')).toBeNull();
      expect(await agreementForBooking(own.db, 'ta')).toBeNull();
      const v3 = await add('en', false, 2);
      const v4 = await add('en', true, 3);
      expect((await currentTemplate(own.db, 'LOAN_AGREEMENT', 'en'))!.id).toBe(v4.id); // the editor's newest version
      expect((await agreementForBooking(own.db, 'en'))).toMatchObject({ id: v3.id, version: 3, isDraft: false });
      // Tamil: a first DRAFT while translating → the English FINAL, not the Tamil draft.
      await add('ta', true, 0);
      expect((await agreementForBooking(own.db, 'ta'))!.id).toBe(v3.id);
      // A Tamil FINAL is preferred for a Tamil customer, even with a newer Tamil draft after it.
      const ta2 = await add('ta', false, 1);
      await add('ta', true, 2);
      expect((await agreementForBooking(own.db, 'ta'))).toMatchObject({ id: ta2.id, language: 'ta', isDraft: false });
      expect((await agreementForBooking(own.db, 'en'))!.id).toBe(v3.id);
    } finally {
      await own.drop();
    }
  });
});

describe('preview', () => {
  it('renders an unsaved body with sample data and a DRAFT watermark (MD only)', async () => {
    const bytes = await previewTemplate(t.db, md.actor, { kind: 'LOAN_AGREEMENT', language: 'en', body: BODY });
    const text = await pdfText(bytes);
    expect(text.flat).toContain('Loan SAMPLE-0001 for Sample Customer, amount ₹2,70,000.00.');
    expect(text.flat).toContain('DRAFT');
    expect(text.flat).toContain('Max O Max Gold Consulting Pvt. Ltd.');
    await expect(previewTemplate(t.db, oh.actor, { kind: 'LOAN_AGREEMENT', language: 'en', body: BODY })).rejects.toThrow(ForbiddenError);
    await expect(previewTemplate(t.db, md.actor, { kind: 'LOAN_AGREEMENT', language: 'en', body: `${BODY} {{nope}}` })).rejects.toThrow(ValidationError);
  });

  it('branding comes from the company setting and the bundled logo', async () => {
    const b = await loadBranding(t.db);
    expect(b.companyLegalName).toBe('Max O Max Gold Consulting Pvt. Ltd.');
    expect(b.logoPng?.slice(0, 4)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  });
});

describe('latestFinalTemplate (final review P-I6): a newer draft never hides the FINAL; a Tamil draft never hides the English FINAL', () => {
  it('FINAL v1 + draft v2 → v1; Tamil draft only + English FINAL → the English FINAL; Tamil FINAL → Tamil', async () => {
    const own = await createTestDb();
    try {
      const md2 = await makeStaff(own.db, { roles: ['MD'], name: 'MD Two' });
      const add = (language: 'en' | 'ta', version: number, isDraft: boolean) => own.db.insert(documentTemplateVersions)
        .values({ kind: 'PAYMENT_RECEIPT', language, version, body: `## Receipt v${version}\n\nReceived {{amountPaid}}.`, isDraft, createdBy: md2.id })
        .returning({ id: documentTemplateVersions.id }).then((r) => r[0]!.id);
      expect(await latestFinalTemplate(own.db, 'PAYMENT_RECEIPT', 'en')).toBeNull();
      const v1 = await add('en', 1, false);
      await add('en', 2, true);
      expect((await currentTemplate(own.db, 'PAYMENT_RECEIPT', 'en'))!.version).toBe(2); // what the generators used to read
      expect(await latestFinalTemplate(own.db, 'PAYMENT_RECEIPT', 'en')).toMatchObject({ id: v1, version: 1, isDraft: false, language: 'en' });
      await add('ta', 1, true);
      expect(await latestFinalTemplate(own.db, 'PAYMENT_RECEIPT', 'ta')).toMatchObject({ id: v1, language: 'en' });
      const ta2 = await add('ta', 2, false);
      expect(await latestFinalTemplate(own.db, 'PAYMENT_RECEIPT', 'ta')).toMatchObject({ id: ta2, language: 'ta' });
    } finally {
      await own.drop();
    }
  });
});
