import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { aiCalls } from '@mmgc/db';
import { AiError } from './errors';
import { ClaudeAiProvider, MODELS, type MessagesClient } from './claude';
import { getAiProvider } from './provider';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

const reply = (json: unknown, usage = { input_tokens: 120, output_tokens: 30 }) => ({
  stop_reason: 'end_turn',
  content: [{ type: 'text', text: JSON.stringify(json) }],
  usage,
});

function stub(impl: (params: Record<string, unknown>) => unknown): MessagesClient & { calls: Record<string, unknown>[]; options: unknown[] } {
  const calls: Record<string, unknown>[] = [];
  const options: unknown[] = [];
  return {
    calls,
    options,
    beta: { messages: { create: vi.fn(async (p: Record<string, unknown>, o?: unknown) => { calls.push(p); options.push(o); return impl(p); }) } },
  } as unknown as MessagesClient & { calls: Record<string, unknown>[]; options: unknown[] };
}

describe('ClaudeAiProvider', () => {
  it('reads a document with the document model and structured output, and logs the call without the payload', async () => {
    const fields = { name: { value: 'KUMAR R', confidence: 0.95 }, fatherName: { value: null, confidence: 0 }, dob: { value: '1980-01-02', confidence: 0.8 }, pan: { value: 'ABCPE1234F', confidence: 0.99 } };
    const client = stub(() => reply({ fields }));
    const ai = new ClaudeAiProvider({ db: t.db, client });
    const r = await ai.extractDocument(
      { purpose: 'REGISTRATION', images: [{ mediaType: 'image/jpeg', dataBase64: 'AAAA' }], schemaName: 'PAN_CARD' },
      { actorStaffId: null, entityType: 'customer', entityId: 'c1' },
    );
    expect(r.fields.pan).toEqual({ value: 'ABCPE1234F', confidence: 0.99 });
    const p = client.calls[0]!;
    expect(p.model).toBe(MODELS.documents);
    expect(MODELS.documents).toBe('claude-opus-5-5');
    expect((p.output_config as { format: { type: string } }).format.type).toBe('json_schema');
    expect(p.fallbacks).toBe('default');
    const rows = await t.db.select().from(aiCalls);
    const row = rows.find((x) => x.entityId === 'c1')!;
    expect(row).toMatchObject({ purpose: 'DOCUMENT_EXTRACT', provider: 'anthropic', model: 'claude-opus-5-5', tokensIn: 120, tokensOut: 30, outcome: 'OK' });
    expect(JSON.stringify(row)).not.toContain('ABCPE1234F');
  });
  it('maps columns with the mapping model and drops fields it was not offered', async () => {
    const client = stub(() => reply({ mappings: [
      { header: 'SUB HEAD', field: 'subHead', confidence: 0.9, reason: 'loan number' },
      { header: 'X', field: 'madeUp', confidence: 0.9, reason: '?' },
    ] }));
    const ai = new ClaudeAiProvider({ db: t.db, client });
    const r = await ai.suggestColumnMapping({ headers: ['SUB HEAD', 'X'], maskedSamples: { 'SUB HEAD': ['G. XXXX'] }, targetFields: [{ field: 'subHead', description: 'Loan number' }] });
    expect(client.calls[0]!.model).toBe('claude-sonnet-5-5');
    expect(r.mappings).toEqual([
      { header: 'SUB HEAD', field: 'subHead', confidence: 0.9, reason: 'loan number' },
      { header: 'X', field: null, confidence: 0, reason: '?' },
    ]);
  });
  it('turns a refusal, bad JSON or an API failure into an AiError and logs the outcome', async () => {
    const refusal = new ClaudeAiProvider({ db: t.db, client: stub(() => ({ stop_reason: 'refusal', content: [], usage: { input_tokens: 5, output_tokens: 0 } })) });
    await expect(refusal.explainIssues({ groups: [{ code: 'A', severity: 'INFO', count: 1, examples: [] }] }, { entityId: 'r1' })).rejects.toThrow(AiError);
    const bad = new ClaudeAiProvider({ db: t.db, client: stub(() => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'not json' }], usage: { input_tokens: 1, output_tokens: 1 } })) });
    await expect(bad.explainIssues({ groups: [] }, { entityId: 'r2' })).rejects.toThrow(AiError);
    const down = new ClaudeAiProvider({ db: t.db, client: stub(() => { throw Object.assign(new Error('boom secret payload'), { name: 'APIConnectionTimeoutError' }); }) });
    await expect(down.explainIssues({ groups: [] }, { entityId: 'r3' })).rejects.toThrow(AiError);
    const rows = await t.db.select().from(aiCalls);
    const by = (id: string) => rows.find((r) => r.entityId === id)!;
    expect(by('r1').outcome).toBe('ERROR');
    expect(by('r1').errorCode).toBe('refusal');
    expect(by('r2').outcome).toBe('INVALID_OUTPUT');
    expect(by('r3').outcome).toBe('TIMEOUT');
    expect(JSON.stringify(rows)).not.toContain('secret payload');
  });
});

describe('ClaudeAiProvider (T0 review)', () => {
  it('logs the model that actually answered (after a fallback) and the usage of every iteration', async () => {
    const client = stub(() => ({
      model: 'claude-fallback-model',
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify({ summaries: [] }) }],
      usage: {
        input_tokens: 50, output_tokens: 10,
        iterations: [
          { type: 'message', model: 'claude-sonnet-5-5', input_tokens: 40, output_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
          { type: 'fallback_message', model: 'claude-fallback-model', input_tokens: 50, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 5 },
        ],
      },
    }));
    await new ClaudeAiProvider({ db: t.db, client }).explainIssues({ groups: [] }, { entityId: 'fb1' });
    const [row] = (await t.db.select().from(aiCalls)).filter((r) => r.entityId === 'fb1');
    expect(row).toMatchObject({ model: 'claude-fallback-model', tokensIn: 95, tokensOut: 12, outcome: 'OK' });
  });
  it('without iterations uses the top-level usage, including cached input', async () => {
    const client = stub(() => ({
      model: 'claude-sonnet-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ summaries: [] }) }],
      usage: { input_tokens: 7, output_tokens: 3, cache_read_input_tokens: 2, cache_creation_input_tokens: 1, iterations: null },
    }));
    await new ClaudeAiProvider({ db: t.db, client }).explainIssues({ groups: [] }, { entityId: 'fb2' });
    const [row] = (await t.db.select().from(aiCalls)).filter((r) => r.entityId === 'fb2');
    expect(row).toMatchObject({ model: 'claude-sonnet-5-5', tokensIn: 10, tokensOut: 3 });
  });
  it('gives documents 90 s and one retry, mapping and explanations 45 s and two', async () => {
    const fields = { name: { value: null, confidence: 0 }, fatherName: { value: null, confidence: 0 }, dob: { value: null, confidence: 0 }, pan: { value: null, confidence: 0 } };
    const client = stub((p) => (p.model === MODELS.documents ? reply({ fields }) : String(p.system).includes('map') ? reply({ mappings: [] }) : reply({ summaries: [] })));
    const ai = new ClaudeAiProvider({ db: t.db, client });
    await ai.extractDocument({ purpose: 'DOCUMENT_UPLOAD', images: [], schemaName: 'PAN_CARD' });
    await ai.suggestColumnMapping({ headers: [], maskedSamples: {}, targetFields: [] });
    await ai.explainIssues({ groups: [] });
    expect(client.options).toEqual([{ timeout: 90_000, maxRetries: 1 }, { timeout: 45_000, maxRetries: 2 }, { timeout: 45_000, maxRetries: 2 }]);
  });
  it('masks issue examples again before they leave (defence in depth)', async () => {
    const client = stub(() => reply({ summaries: [] }));
    await new ClaudeAiProvider({ db: t.db, client }).explainIssues({ groups: [{
      code: 'BAD_AADHAAR', severity: 'WARNING', count: 2,
      examples: ['Row 12: Aadhaar 2341 2341 2346 has a wrong check digit', 'Row 13: phone 9876543210, PAN ABCPE1234F, account 001234567890'],
    }] });
    const sent = JSON.stringify(client.calls[0]!.messages);
    for (const v of ['2341 2341 2346', '9876543210', 'ABCPE1234F', '001234567890']) expect(sent).not.toContain(v);
    expect(sent).toContain('Row 12: Aadhaar XXXX XXXX XXXX has a wrong check digit');
  });
});

describe('getAiProvider', () => {
  const original = process.env.ANTHROPIC_API_KEY;
  afterEach(() => {
    if (original === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = original;
  });
  it('is off (null) without ANTHROPIC_API_KEY and a Claude provider with it', () => {
    delete process.env.ANTHROPIC_API_KEY;
    expect(getAiProvider(t.db)).toBeNull();
    process.env.ANTHROPIC_API_KEY = 'sk-test-not-real';
    expect(getAiProvider(t.db)).toBeInstanceOf(ClaudeAiProvider);
  });
});
