// Stage 3b contracts in @mmgc/pdf: decision 6.2 (provisional answers, 1 Dec 2026) — a loan agreement must contain the customer
// name, loan number, amount and jewel list placeholders (and {{schemeTerms}}); a FINAL saved before the rule is never
// used for booking. The 3b MD-worded kinds validate their own placeholders; their previews are the tracks' renderers.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { documentTemplateVersions } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { ValidationError } from '@mmgc/platform';
import { makeStaff } from '@mmgc/platform/testing';
import { EDITABLE_TEMPLATE_KINDS, NO_FINAL_AGREEMENT_MESSAGE, agreementForBooking, previewTemplate, validateTemplateBody } from './index';

const COMPLETE = '## Agreement\n\n{{customerName}} {{loanNo}} {{principal}}\n\n{{schemeTerms}}\n\n{{jewelTable}}';

describe('decision 6.2: required agreement placeholders', () => {
  it('a body without the customer name, loan number, amount or jewel list is refused, naming what is missing', () => {
    expect(validateTemplateBody('LOAN_AGREEMENT', COMPLETE)).toBe(COMPLETE);
    for (const p of ['customerName', 'loanNo', 'principal', 'jewelTable', 'schemeTerms']) {
      expect(() => validateTemplateBody('LOAN_AGREEMENT', COMPLETE.replace(`{{${p}}}`, '')), p).toThrow(new RegExp(`must include \\{\\{${p}\\}\\}`));
    }
    expect(NO_FINAL_AGREEMENT_MESSAGE).toMatch(/customer name, loan number, amount, jewel list/);
  });
  it('3b MD-worded kinds are editable with their own placeholders; fixed layouts are not', () => {
    expect(EDITABLE_TEMPLATE_KINDS).toEqual(['LOAN_AGREEMENT', 'PAYMENT_RECEIPT', 'CLOSURE_SLIP', 'TOPUP_ADDENDUM', 'PURCHASE_CONSENT', 'PURCHASE_SLIP', 'TAKEOVER_ACK']);
    expect(validateTemplateBody('PAYMENT_RECEIPT', '## Receipt\n\nReceived {{amountPaid}} on {{receiptDate}}.')).toContain('{{amountPaid}}');
    expect(() => validateTemplateBody('PAYMENT_RECEIPT', '## Receipt\n\nLoan {{schemeTerms}} received.')).toThrow(/cannot be used in this document/);
    expect(() => validateTemplateBody('PURCHASE_CONSENT', '## Consent\n\nI, {{customerName}}, sell my gold.')).toThrow(/must include \{\{jewelTable\}\}/);
    expect(() => validateTemplateBody('PART_RELEASE_SLIP', '## Slip\n\nA fixed layout cannot be edited.')).toThrow(ValidationError);
  });
});

describe('decision 6.2: booking never uses an incomplete FINAL', () => {
  let t: TestDb;
  beforeAll(async () => { t = await createTestDb(); });
  afterAll(async () => { await t.drop(); });
  it('the latest FINAL lacking a required placeholder → null (refused), never an older complete one', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'] });
    await t.db.insert(documentTemplateVersions).values({ kind: 'LOAN_AGREEMENT', language: 'en', version: 3, body: COMPLETE, isDraft: false, createdBy: md.id });
    expect((await agreementForBooking(t.db, 'en'))?.version).toBe(3);
    // A FINAL published before the rule (written directly; the editor refuses it now).
    await t.db.insert(documentTemplateVersions).values({
      kind: 'LOAN_AGREEMENT', language: 'en', version: 4, body: '## Agreement\n\n{{loanNo}}\n\n{{schemeTerms}}', isDraft: false, createdBy: md.id,
    });
    expect(await agreementForBooking(t.db, 'en')).toBeNull();
  });
  it('the preview of a 3b kind goes to its track renderer (track A: the payment receipt, always DRAFT)', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'] });
    const pdf = await previewTemplate(t.db, md.actor, { kind: 'PAYMENT_RECEIPT', language: 'en', body: '## Receipt\n\nReceived {{amountPaid}}.' });
    expect(Buffer.from(pdf.slice(0, 5)).toString('latin1')).toBe('%PDF-');
  });
});
