import type { DbOrTx } from '@mmgc/db';
import { AiError } from './errors';
import { logAiCall, type AiPurpose } from './log';
import {
  DOCUMENT_SCHEMAS, type AiCallContext, type AiProvider, type DocumentSchemaName, type ExplainIssuesInput, type ExplainIssuesResult,
  type ComparePhotosInput, type ComparePhotosResult, type StructureNoteInput, type StructureNoteResult, type WriteBriefInput, type WriteBriefResult, type RouteQuestionInput, type RouteQuestionResult, type ExtractDocumentInput, type ExtractDocumentResult, type ExtractedField, type SuggestColumnMappingInput,
  type SuggestColumnMappingResult, type SuggestSchemeInput, type SuggestSchemeResult,
} from './types';

export interface FakeAiOptions {
  /** When given, every call is logged to ai_calls (provider 'fake'). */
  db?: DbOrTx;
  /** Per schema, the fields to return (others come back null / 0). */
  documents?: Partial<Record<DocumentSchemaName, Record<string, ExtractedField>>>;
  /** header -> field, returned with confidence 0.8. */
  mappings?: Record<string, string>;
  /** Stage 10 · D: the photo comparison to return (default SAME at 0.95). */
  photoMatch?: ComparePhotosResult;
  /** Stage 10 · F: brief lines to return (default: one line per figure) and the routing answer (default: none). */
  briefLines?: string[];
  route?: RouteQuestionResult;
  /** Every call throws AiError (for error-path tests). */
  fail?: boolean;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Deterministic stand-in for tests and local demos. Never calls a network. */
export class FakeAiProvider implements AiProvider {
  readonly name = 'fake';
  constructor(private readonly opts: FakeAiOptions = {}) {}

  private async run<T>(purpose: AiPurpose, ctx: AiCallContext | undefined, fn: () => T): Promise<T> {
    const ok = !this.opts.fail;
    if (this.opts.db) {
      await logAiCall(this.opts.db, {
        purpose, provider: 'fake', model: 'fake', tokensIn: 0, tokensOut: 0, outcome: ok ? 'OK' : 'ERROR', latencyMs: 0, ctx,
        errorCode: ok ? null : 'fake_failure',
      });
    }
    if (!ok) throw new AiError();
    return fn();
  }

  extractDocument(input: ExtractDocumentInput, ctx?: AiCallContext): Promise<ExtractDocumentResult> {
    return this.run('DOCUMENT_EXTRACT', ctx, () => {
      const given = this.opts.documents?.[input.schemaName] ?? {};
      const fields: Record<string, ExtractedField> = {};
      for (const f of DOCUMENT_SCHEMAS[input.schemaName].fields) fields[f] = given[f] ?? { value: null, confidence: 0 };
      return { fields };
    });
  }

  suggestColumnMapping(input: SuggestColumnMappingInput, ctx?: AiCallContext): Promise<SuggestColumnMappingResult> {
    return this.run('COLUMN_MAPPING', ctx, () => ({
      mappings: input.headers.map((header) => {
        const fixture = this.opts.mappings?.[header];
        if (fixture && input.targetFields.some((t) => t.field === fixture)) {
          return { header, field: fixture, confidence: 0.8, reason: 'fake: fixture' };
        }
        const same = input.targetFields.find((t) => norm(t.field) === norm(header));
        if (same) return { header, field: same.field, confidence: 0.9, reason: 'fake: header equals field' };
        return { header, field: null, confidence: 0, reason: 'fake: no match' };
      }),
    }));
  }

  explainIssues(input: ExplainIssuesInput, ctx?: AiCallContext): Promise<ExplainIssuesResult> {
    return this.run('ISSUE_EXPLAIN', ctx, () => ({
      summaries: input.groups.map((g) => ({ code: g.code, summary: `${g.count} rows: ${g.code}`, suggestedFix: null })),
    }));
  }

  /** The one scheme at the sheet's monthly rate (fake: deterministic), else none. */
  suggestScheme(input: SuggestSchemeInput, ctx?: AiCallContext): Promise<SuggestSchemeResult> {
    return this.run('SCHEME_SUGGEST', ctx, () => {
      const same = input.schemes.filter((s) => s.monthlyRateBps !== null && s.monthlyRateBps === input.sheetRateBpsPerMonth);
      return same.length === 1
        ? { schemeCode: same[0]!.code, reason: 'fake: same monthly rate', confidence: 0.9 }
        : { schemeCode: null, reason: 'fake: no single scheme at that rate', confidence: 0 };
    });
  }

  compareJewelPhotos(_input: ComparePhotosInput, ctx?: AiCallContext): Promise<ComparePhotosResult> {
    return this.run('PHOTO_MATCH', ctx, () => this.opts.photoMatch ?? { verdict: 'SAME', confidence: 0.95, note: 'fake: same' });
  }

  /** Fake: the text as the note; every ₹ amount; no dates (deterministic). */
  structureNote(input: StructureNoteInput, ctx?: AiCallContext): Promise<StructureNoteResult> {
    return this.run('NOTE_STRUCTURE', ctx, () => ({
      note: input.text.trim(), language: /[\u0B80-\u0BFF]/.test(input.text) ? 'ta' : 'en',
      amounts: [...input.text.matchAll(/₹\s?([\d,]+)/g)].map((m) => ({ rupees: m[1]!.replace(/,/g, ''), what: 'fake: amount said' })), dates: [], nextSteps: [],
    }));
  }

  writeBrief(input: WriteBriefInput, ctx?: AiCallContext): Promise<WriteBriefResult> {
    return this.run('BRIEF_WRITE', ctx, () => ({ lines: this.opts.briefLines ?? input.figures.map((f) => `${f.label}: {{${f.key}}}`) }));
  }

  routeQuestion(_input: RouteQuestionInput, ctx?: AiCallContext): Promise<RouteQuestionResult> {
    return this.run('ASK_ROUTE', ctx, () => this.opts.route ?? { tool: null, args: {}, reason: 'fake: no route' });
  }
}
