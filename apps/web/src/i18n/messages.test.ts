import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { NAMESPACES, messages } from './messages';

const DIR = fileURLToPath(new URL('../../messages/en/', import.meta.url));

describe('per-namespace messages', () => {
  it('loads every file in messages/en, one namespace per file', () => {
    const files = readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, '')).sort();
    expect([...NAMESPACES].sort()).toEqual(files);
    for (const f of files) {
      expect(JSON.parse(readFileSync(`${DIR}${f}.json`, 'utf8'))).toEqual(messages[f as keyof typeof messages]);
    }
  });
  it('has a namespace for each Stage 2 track', () => {
    for (const ns of ['customers', 'registration', 'aadhaar', 'documents', 'customer360', 'relationships', 'import', 'security']) {
      expect(NAMESPACES).toContain(ns);
    }
  });
  it('has a namespace for each Stage 3a track', () => {
    for (const ns of ['interest', 'appraisal', 'workflow', 'payout', 'ledger', 'pdf', 'goldLoan']) expect(NAMESPACES).toContain(ns);
  });
  it('has a namespace for each Stage 4 track', () => {
    for (const ns of ['custody', 'lockers', 'audits', 'field', 'transit', 'insurance', 'goldPosition']) expect(NAMESPACES).toContain(ns);
  });
  it('keeps the Stage 1 keys', () => {
    expect(messages.common.unexpectedError).toMatch(/Something went wrong/);
    expect(messages.auth).toBeTypeOf('object');
  });
});
