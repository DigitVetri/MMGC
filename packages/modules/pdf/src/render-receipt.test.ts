// Track A: the payment receipt PDF — receipt number, split, balance after, the plain UPI QR (or its hint), the draft-wording
// note until a FINAL receipt template exists, and the MD's wording with placeholders filled.
import { describe, expect, it } from 'vitest';
import { balanceRows, renderPaymentReceipt, sampleReceiptPaymentData, upiAmount, upiPayUri } from './render-receipt';
import { pdfText } from './pdf-text.test-util';
import type { RenderOptions, TemplateVersionRow } from './types';

const branding = { companyName: 'MMGC', companyLegalName: 'MMGC Gold Finance Pvt Ltd', companyAddress: '1 Main Road, Madurai', companyPhone: '0452 000000', logoPng: null };
const opts = (o: Partial<RenderOptions> = {}): RenderOptions => ({ language: 'en', draft: false, branding, ...o });
const template = (body: string, isDraft = false): TemplateVersionRow => ({
  id: '00000000-0000-4000-8000-0000000000aa', kind: 'PAYMENT_RECEIPT', language: 'en', version: 2, body, isDraft, note: null, createdByName: 'MD', createdAt: new Date(0),
});

describe('upi intent', () => {
  it('₹2,481.43 → am=2481.43; the payee is MMGC, the note names the loan, the reference is the receipt', () => {
    expect(upiAmount(248_143n)).toBe('2481.43');
    expect(upiAmount(5n)).toBe('0.05');
    expect(upiPayUri({ vpa: 'mmgc@okbank', payeeName: 'MMGC', amountPaise: 248_143n, loanNo: 'GRC 5970', receiptNo: 'GRC-R000001' }))
      .toBe('upi://pay?pa=mmgc%40okbank&pn=MMGC&am=2481.43&cu=INR&tn=Loan%20GRC%205970&tr=GRC-R000001');
  });
});

describe('renderPaymentReceipt', () => {
  it('fixed layout: receipt no, split, balance after, the QR hint while the UPI id is unset, the draft-wording note', async () => {
    const t = await pdfText(await renderPaymentReceipt(sampleReceiptPaymentData(), null, opts()));
    for (const s of ['Payment receipt', 'SMP-R000001', '1 Dec 2026', 'SAMPLE-0001', '₹10,000.00', 'Interest', '₹2,700.00', 'Principal', '₹7,285.60',
      'Loan after this payment', '₹82,714.40', 'UPI QR not printed']) expect(t.flat).toContain(s);
    expect(t.flat).toContain('DRAFT wording');
  });
  it('with the UPI id set: a QR image and the next due; an MD FINAL template’s wording is filled and drops the draft note', async () => {
    const d = { ...sampleReceiptPaymentData(), upiQr: upiPayUri({ vpa: 'mmgc@okbank', payeeName: 'MMGC', amountPaise: 248_143n, loanNo: 'SAMPLE-0001', receiptNo: 'SMP-R000001' }) };
    const bytes = await renderPaymentReceipt(d, template('## Thank you\n\nReceived {{amountPaid}} ({{amountInWords}}) on loan {{loanNo}}. Next due {{nextDueAmount}} on {{nextDueDate}}.'), opts());
    const t = await pdfText(bytes);
    expect(t.flat).toContain('Thank you');
    expect(t.flat).toContain('Received ₹10,000.00');
    expect(t.flat).toContain('Next due ₹2,481.43 on 1 Jan 2027');
    expect(t.flat).not.toContain('UPI QR not printed');
    expect(t.flat).not.toContain('DRAFT wording');
    expect(Buffer.from(bytes).includes(Buffer.from('/Subtype /Image'))).toBe(true);
  });
  it('an excess kept as credit is its own line', async () => {
    const d = { ...sampleReceiptPaymentData(), split: { ...sampleReceiptPaymentData().split, excessPaise: 50_000n }, excessHandling: 'CUSTOMER_CREDIT' as const, creditHeldPaise: 50_000n };
    const t = await pdfText(await renderPaymentReceipt(d, null, opts()));
    expect(t.flat).toContain('Extra (kept as your credit)');
    expect(t.flat).toContain('Your credit with us');
  });
});

describe('final review I-3: "Loan after this payment" is never a closing amount', () => {
  it('gold: the total is what is owed after the payment (closing charges extra) — never "to close today"', async () => {
    const t = await pdfText(await renderPaymentReceipt(sampleReceiptPaymentData(), null, opts()));
    expect(t.flat).not.toContain('Total to close today');
    expect(t.flat).toContain('Total owed after this payment (closing charges, if any, are extra)');
  });
  it('EMI: principal still to repay, interest, charges (no penal row); the rows add up to the total', () => {
    const rows = balanceRows({ principalPaise: 8_000_000n, interestPaise: 75_000n, penalPaise: 0n, feesPaise: 50_000n, totalPaise: 8_125_000n, emi: true });
    expect(rows.map((r) => r[0])).toEqual(['Principal still to repay', 'Interest due', 'Charges due', 'Total owed after this payment (a foreclosure charge, if any, is extra)']);
    expect(rows.map((r) => r[1])).toEqual(['₹80,000.00', '₹750.00', '₹500.00', '₹81,250.00']);
  });
});
