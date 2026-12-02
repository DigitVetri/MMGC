// Track C: the closure slip (MD wording or the fixed layout) and the part-release slip (fixed layout).
import { describe, expect, it } from 'vitest';
import { mmgcLogoPng } from './layout';
import { pdfText } from './pdf-text.test-util';
import { previewClosureSlip, renderClosureSlip, type ClosureSlipData } from './render-closing';
import type { RenderOptions, TemplateVersionRow } from './types';

const opts: RenderOptions = {
  language: 'en', draft: false,
  branding: { companyName: 'MMGC', companyLegalName: 'Max O Max Gold Consulting Pvt. Ltd.', companyAddress: 'Coimbatore', companyPhone: '0', logoPng: mmgcLogoPng() },
};
const data: ClosureSlipData = {
  kind: 'CLOSURE_SLIP', source: { type: 'loan_event', id: '00000000-0000-4000-8000-000000000001' }, branchName: 'Gandhipuram',
  customer: { name: 'Kumar S', cid: 'CID00000001' }, loan: { subHead: 'GRC0007', loanDate: '2026-11-01', principalPaise: 9_000_000n },
  date: '2026-11-06', generatedAt: new Date('2026-11-06T11:00:00+05:30'),
  settlement: [{ label: 'Principal', paise: 9_000_000n }, { label: 'Interest', paise: 135_000n }, { label: 'Penal', paise: 0n }],
  amountSettledPaise: 9_135_000n, receiptNos: ['GRC-R000042'],
  jewels: [
    { lineNo: 1, description: 'Chain', category: 'CHAIN', grossMg: 12_500, netMg: 12_000, purityPpt: 916 },
    { lineNo: 2, description: 'Ring', category: 'RING', grossMg: 8_000, netMg: 8_000, purityPpt: 916 },
  ],
  lotNo: 'LOT000042', partRelease: null,
};
const template = (body: string, isDraft = false): TemplateVersionRow => ({
  id: '00000000-0000-4000-8000-0000000000aa', kind: 'CLOSURE_SLIP', language: 'en', version: 2, body, isDraft, note: null, createdByName: 'MD', createdAt: new Date(),
});

describe('renderClosureSlip', () => {
  it('fixed layout: the settlement, the receipt and the jewels to hand back, dates as "6 Nov 2026"', async () => {
    const t = await pdfText(await renderClosureSlip(data, null, opts));
    expect(t.flat).toContain('Loan closure slip');
    expect(t.flat).toContain('GRC0007');
    expect(t.flat).toContain('6 Nov 2026');
    expect(t.flat).toContain('91,350.00');
    expect(t.flat).toContain('GRC-R000042');
    expect(t.flat).toContain('Chain');
    expect(t.flat).toContain('LOT000042');
    expect(t.flat).not.toMatch(/2026-11-06/);
  });
  it('MD wording: placeholders filled, tables expanded, DRAFT when the template is a draft', async () => {
    const body = '## Closure of {{loanNo}}\n\n{{customerName}} ({{customerCid}}) settled {{amountSettled}} on {{closureDate}}.\n\n{{settlementTable}}\n\n{{jewelTable}}\n\nNet weight returned {{totalNetWeight}}.';
    const t = await pdfText(await renderClosureSlip(data, template(body), opts));
    expect(t.flat).toContain('Closure of GRC0007');
    expect(t.flat).toContain('Kumar S (CID00000001) settled ₹91,350.00 on 6 Nov 2026');
    expect(t.flat).toContain('Interest');
    expect(t.flat).toContain('20.000 g');
    expect(t.flat).not.toContain('{{');
    const draft = await pdfText(await renderClosureSlip(data, template(body, true), opts));
    expect(draft.flat).toContain('DRAFT');
  });
  it('part-release slip: the jewels released, the jewels kept and the principal left', async () => {
    const t = await pdfText(await renderClosureSlip({
      ...data, kind: 'PART_RELEASE_SLIP', jewels: [data.jewels[0]!], settlement: [{ label: 'Principal', paise: 5_000_000n }, { label: 'Interest', paise: 45_000n }, { label: 'Penal', paise: 0n }],
      amountSettledPaise: 5_045_000n, partRelease: { requestRef: 'REQ000123', keptJewels: [data.jewels[1]!], principalAfterPaise: 4_000_000n },
    }, null, opts));
    expect(t.flat).toContain('Part-release slip');
    expect(t.flat).toContain('REQ000123');
    expect(t.flat).toContain('50,450.00');
    expect(t.flat).toContain('Jewels kept with the loan');
    expect(t.flat).toContain('40,000.00');
  });
  it('preview renders clearly fake sample data as a DRAFT', async () => {
    const t = await pdfText(await previewClosureSlip(template('## {{loanNo}}\n\n{{jewelTable}}'), opts));
    expect(t.flat).toContain('SAMPLE-1');
    expect(t.flat).toContain('DRAFT');
  });
});
