import { z } from 'zod';
import { DOCUMENT_SCHEMAS, type DocumentSchemaName } from './types';

const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

export const extractedFieldSchema = z.object({
  value: z.string().nullable(),
  confidence: z.number().transform(clamp01),
});

export function documentResultSchema(name: DocumentSchemaName) {
  const shape = Object.fromEntries(DOCUMENT_SCHEMAS[name].fields.map((f) => [f, extractedFieldSchema]));
  return z.object({ fields: z.object(shape) });
}

export const mappingResultSchema = z.object({
  mappings: z.array(z.object({
    header: z.string(),
    field: z.string().nullable(),
    confidence: z.number().transform(clamp01),
    reason: z.string(),
  })),
});

export const explainResultSchema = z.object({
  summaries: z.array(z.object({ code: z.string(), summary: z.string(), suggestedFix: z.string().nullable() })),
});

// JSON Schemas for structured output (no numeric bounds: those are enforced above by clamping).
const fieldJson = {
  type: 'object',
  properties: { value: { type: ['string', 'null'] }, confidence: { type: 'number' } },
  required: ['value', 'confidence'],
  additionalProperties: false,
};

export function documentJsonSchema(name: DocumentSchemaName): Record<string, unknown> {
  const fields = DOCUMENT_SCHEMAS[name].fields;
  return {
    type: 'object',
    properties: {
      fields: {
        type: 'object',
        properties: Object.fromEntries(fields.map((f) => [f, fieldJson])),
        required: [...fields],
        additionalProperties: false,
      },
    },
    required: ['fields'],
    additionalProperties: false,
  };
}

export const MAPPING_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    mappings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          header: { type: 'string' },
          field: { type: ['string', 'null'] },
          confidence: { type: 'number' },
          reason: { type: 'string' },
        },
        required: ['header', 'field', 'confidence', 'reason'],
        additionalProperties: false,
      },
    },
  },
  required: ['mappings'],
  additionalProperties: false,
};

export const EXPLAIN_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    summaries: {
      type: 'array',
      items: {
        type: 'object',
        properties: { code: { type: 'string' }, summary: { type: 'string' }, suggestedFix: { type: ['string', 'null'] } },
        required: ['code', 'summary', 'suggestedFix'],
        additionalProperties: false,
      },
    },
  },
  required: ['summaries'],
  additionalProperties: false,
};

/** Keeps one suggestion per input header (input order); a field the caller did not offer becomes null. */
export function normaliseMappings(
  headers: string[],
  allowed: ReadonlySet<string>,
  got: z.infer<typeof mappingResultSchema>['mappings'],
) {
  return headers.map((header) => {
    const m = got.find((x) => x.header === header);
    if (!m) return { header, field: null, confidence: 0, reason: '' };
    const ok = m.field !== null && allowed.has(m.field);
    return { header, field: ok ? m.field : null, confidence: ok ? m.confidence : 0, reason: m.reason };
  });
}

/** Stage 3b: the scheme suggestion for an imported loan (code or null, a reason, 0–1 confidence). */
export const suggestSchemeResultSchema = z.object({
  schemeCode: z.string().nullable(),
  reason: z.string().max(500),
  confidence: z.number().min(0).max(1),
});
export const SUGGEST_SCHEME_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: { schemeCode: { type: ['string', 'null'] }, reason: { type: 'string' }, confidence: { type: 'number' } },
  required: ['schemeCode', 'reason', 'confidence'],
  additionalProperties: false,
};

/** Stage 10 · D: is the jewel in the new photos the jewel in the reference photos? */
export const comparePhotosResultSchema = z.object({
  verdict: z.enum(['SAME', 'DIFFERENT', 'UNSURE']),
  confidence: z.number().min(0).max(1),
  note: z.string().max(500),
});
export const COMPARE_PHOTOS_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: { verdict: { type: 'string', enum: ['SAME', 'DIFFERENT', 'UNSURE'] }, confidence: { type: 'number' }, note: { type: 'string' } },
  required: ['verdict', 'confidence', 'note'],
  additionalProperties: false,
};
