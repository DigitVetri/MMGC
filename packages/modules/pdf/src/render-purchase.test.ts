// Track D: the purchase consent form and purchase slip — the MD's wording with the jewels, weights, rate, deductions and
// net filled in (spec §1 decision; PDF §7.5); always the latest FINAL version (customer's language, else English).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { makeStaff } from '@mmgc/platform/testing';
import { mmgcLogoPng } from './layout';
import { pdfText } from './pdf-text.test-util';
import {
  PURCHASE_SAMPLE_DATA, finalPurchaseTemplate, previewPurchaseConsent, purchaseTemplateValues, renderPurchaseConsent, type PurchaseConsentData,
} from './render-purchase';
import { addTemplateVersion } from './templates';
import type { RenderOptions, TemplateVersionRow } from './types';

const opts: RenderOptions = {
  language: 'en', draft: false,
  branding: { companyName: 'MMGC', companyLegalName: 'MMGC Finance Pvt Ltd', companyAddress: '1 Main Road, Madurai', companyPhone: '0452 000000', logoPng: mmgcLogoPng() },
};
const BODY = [
  '## Consent to sell gold',
  'I, {{customerName}} ({{customerCid}}), sell the jewels below to {{companyLegalName}} under purchase {{purchaseRef}} on {{purchaseDate}}.',
  '{{jewelTable}}',
  'Total net weight {{totalNetWeight}} at {{goldRate}} (rates of {{goldRateDate}}): {{metalValue}}.',
  '{{deductionTable}}',
  'Loan settled: {{loanSettlement}}. Net payable to me: {{netPayable}} ({{netPayableInWords}}).',
].join('\n\n');
const template = (over: Partial<TemplateVersionRow> = {}): TemplateVersionRow => ({
  id: '00000000-0000-4000-8000-000000000001', kind: 'PURCHASE_CONSENT', language: 'en', version: 3, body: BODY, isDraft: false, note: null,
  createdByName: 'MD One', createdAt: new Date('2026-12-01T10:00:00Z'), ...over,
});
const data: PurchaseConsentData = { ...PURCHASE_SAMPLE_DATA, kind: 'PURCHASE_CONSENT', source: { type: 'gold_purchase', id: '00000000-0000-4000-8000-0000000000ff' } };

describe('purchase consent form (track D)', () => {
  it('fills every placeholder: jewels, weights, rate, each deduction, the loan netted and the net in words', async () => {
    const v = purchaseTemplateValues(data, opts);
    // Sample: 20 g of 916 at ₹7,200 = ₹1,44,000; deductions ₹2,880 + ₹1,440 + ₹100 = ₹4,420; loan ₹51,600; net ₹87,980.
    expect(v.metalValue).toBe('₹1,44,000.00');
    expect(v.goldRate).toBe('916: ₹7,200.00 per gram');
    expect(v.loanSettlement).toBe('₹51,600.00 (loan GRC0001, closed by this purchase)');
    expect(v.netPayable).toBe('₹87,980.00');
    expect(v.netPayableInWords).toMatch(/Eighty Seven Thousand Nine Hundred Eighty/i);
    const t = await pdfText(await renderPurchaseConsent(data, template(), opts));
    for (const s of ['Consent to sell gold', 'SAMPLE CUSTOMER', 'PUR000123', 'Chain', 'Ring', '20.000 g', 'Melting loss', '2% of the metal value', '₹2,880.00',
      'Testing charge', '₹100.00', '₹87,980.00', 'GRC0001']) expect(t.flat, s).toContain(s);
    expect(t.flat).not.toContain('{{');
  });

  it('the purchase slip adds how the net was paid', async () => {
    const t = await pdfText(await renderPurchaseConsent({ ...data, kind: 'PURCHASE_SLIP', payout: { mode: 'BANK', reference: 'UTR123456' } },
      template({ kind: 'PURCHASE_SLIP', body: `${BODY}\n\nPaid by {{payoutMode}}, reference {{payoutReference}}.` }), opts));
    expect(t.flat).toContain('Paid by Bank transfer, reference UTR123456');
  });

  it('fresh gold (no loan) says so; a draft template prints DRAFT; no template is refused', async () => {
    expect(purchaseTemplateValues({ ...data, loan: null }, opts).loanSettlement).toBe('None');
    const t = await pdfText(await renderPurchaseConsent(data, template({ isDraft: true }), opts));
    expect(t.flat).toContain('DRAFT');
    await expect(renderPurchaseConsent(data, null, opts)).rejects.toThrow(/final/i);
  });

  it('preview renders clearly fake sample data, always DRAFT', async () => {
    const t = await pdfText(await previewPurchaseConsent(template(), opts));
    expect(t.flat).toContain('SAMPLE CUSTOMER');
    expect(t.flat).toContain('DRAFT');
  });
});

describe('finalPurchaseTemplate (decision Q4 for the consent form)', () => {
  let db: TestDb;
  beforeAll(async () => { db = await createTestDb(); });
  afterAll(async () => { await db?.drop(); });

  it('the latest FINAL version in the customer language, else English; never a draft; null without one', async () => {
    const md = await makeStaff(db.db, { roles: ['MD'] });
    expect(await finalPurchaseTemplate(db.db, 'PURCHASE_CONSENT', 'ta')).toBeNull();
    await addTemplateVersion(db.db, md.actor, { kind: 'PURCHASE_CONSENT', language: 'en', body: BODY, isDraft: false, expectedVersion: 0 });
    await addTemplateVersion(db.db, md.actor, { kind: 'PURCHASE_CONSENT', language: 'en', body: `${BODY}\n\nNew draft words here.`, isDraft: true, expectedVersion: 1 });
    const en = await finalPurchaseTemplate(db.db, 'PURCHASE_CONSENT', 'ta');
    expect([en?.language, en?.version, en?.isDraft]).toEqual(['en', 1, false]);
    await addTemplateVersion(db.db, md.actor, { kind: 'PURCHASE_CONSENT', language: 'ta', body: BODY, isDraft: false, expectedVersion: 0 });
    expect((await finalPurchaseTemplate(db.db, 'PURCHASE_CONSENT', 'ta'))?.language).toBe('ta');
    expect(await finalPurchaseTemplate(db.db, 'PURCHASE_SLIP', 'en')).toBeNull();
  });
});
