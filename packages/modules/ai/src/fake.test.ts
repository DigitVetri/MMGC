import { describe, expect, it } from 'vitest';
import { FakeAiProvider } from './fake';
import { DOCUMENT_SCHEMAS } from './types';

describe('FakeAiProvider', () => {
  it('returns every field of the schema, null with 0 confidence unless a fixture is given', async () => {
    const ai = new FakeAiProvider({ documents: { PAN_CARD: { pan: { value: 'ABCPE1234F', confidence: 0.97 } } } });
    const r = await ai.extractDocument({ purpose: 'REGISTRATION', images: [{ mediaType: 'image/jpeg', dataBase64: 'AA==' }], schemaName: 'PAN_CARD' });
    expect(Object.keys(r.fields).sort()).toEqual([...DOCUMENT_SCHEMAS.PAN_CARD.fields].sort());
    expect(r.fields.pan).toEqual({ value: 'ABCPE1234F', confidence: 0.97 });
    expect(r.fields.name).toEqual({ value: null, confidence: 0 });
  });
  it('maps headers that match a field or a fixture, deterministically', async () => {
    const ai = new FakeAiProvider({ mappings: { 'INT/EMI': 'interestPaise' } });
    const r = await ai.suggestColumnMapping({
      headers: ['CID', 'INT/EMI', 'Mystery'],
      maskedSamples: {},
      targetFields: [{ field: 'cid', description: 'Customer id' }, { field: 'interestPaise', description: 'Pending interest' }],
    });
    expect(r.mappings).toEqual([
      { header: 'CID', field: 'cid', confidence: 0.9, reason: 'fake: header equals field' },
      { header: 'INT/EMI', field: 'interestPaise', confidence: 0.8, reason: 'fake: fixture' },
      { header: 'Mystery', field: null, confidence: 0, reason: 'fake: no match' },
    ]);
  });
  it('explains each issue group', async () => {
    const r = await new FakeAiProvider().explainIssues({ groups: [{ code: 'MISSING_CID', severity: 'BLOCKER', count: 3, examples: [] }] });
    expect(r.summaries).toEqual([{ code: 'MISSING_CID', summary: '3 rows: MISSING_CID', suggestedFix: null }]);
  });
  it('can be told to fail, for error-path tests', async () => {
    await expect(new FakeAiProvider({ fail: true }).explainIssues({ groups: [] })).rejects.toThrow(/AI/);
  });
});

describe('suggestScheme (fake; Stage 3b imported loans)', () => {
  it('suggests the one scheme at the Excel monthly rate, else none', async () => {
    const { FakeAiProvider: F } = await import('./fake');
    const f = new F();
    const schemes = [{ code: 'A', name: 'A', monthlyRateBps: 200 }, { code: 'B', name: 'B', monthlyRateBps: 300 }];
    expect((await f.suggestScheme({ sheetRateBpsPerMonth: 300, principalPaise: '100', schemes })).schemeCode).toBe('B');
    expect((await f.suggestScheme({ sheetRateBpsPerMonth: 250, principalPaise: '100', schemes })).schemeCode).toBeNull();
  });
});
