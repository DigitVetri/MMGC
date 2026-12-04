import Anthropic from '@anthropic-ai/sdk';
import type { DbOrTx } from '@mmgc/db';
import type { ZodType } from 'zod';
import { AiError } from './errors';
import { logAiCall, type AiOutcome, type AiPurpose } from './log';
import { maskIssueExample } from './mask';
import {
  COMPARE_PHOTOS_JSON_SCHEMA, EXPLAIN_JSON_SCHEMA, STRUCTURE_NOTE_JSON_SCHEMA, structureNoteResultSchema, WRITE_BRIEF_JSON_SCHEMA, writeBriefResultSchema, ROUTE_QUESTION_JSON_SCHEMA, routeQuestionResultSchema, MAPPING_JSON_SCHEMA, comparePhotosResultSchema, SUGGEST_SCHEME_JSON_SCHEMA, documentJsonSchema, documentResultSchema, explainResultSchema,
  mappingResultSchema, normaliseMappings, suggestSchemeResultSchema,
} from './schemas';
import {
  DOCUMENT_SCHEMAS, type AiCallContext, type AiImage, type AiProvider, type ComparePhotosInput, type ComparePhotosResult, type StructureNoteInput, type StructureNoteResult, type WriteBriefInput, type WriteBriefResult, type RouteQuestionInput, type RouteQuestionResult, type ExplainIssuesInput, type ExplainIssuesResult, type ExtractDocumentInput,
  type ExtractDocumentResult, type SuggestColumnMappingInput, type SuggestColumnMappingResult, type SuggestSchemeInput, type SuggestSchemeResult,
} from './types';

/** Spec §1: Opus for reading documents, Sonnet for import column mapping (and issue summaries). */
export const MODELS = {
  documents: 'claude-opus-5-5',
  mapping: 'claude-sonnet-5-5',
  explain: 'claude-sonnet-5-5',
  schemes: 'claude-sonnet-5-5',
  photos: 'claude-opus-5-5',
  notes: 'claude-sonnet-5-5',
  brief: 'claude-sonnet-5-5',
  ask: 'claude-sonnet-5-5',
} as const;

/** Per call type: reading a document is slow (big images, high effort) but rarely worth retrying twice. */
const LIMITS = {
  DOCUMENT_EXTRACT: { timeout: 90_000, maxRetries: 1 },
  COLUMN_MAPPING: { timeout: 45_000, maxRetries: 2 },
  ISSUE_EXPLAIN: { timeout: 45_000, maxRetries: 2 },
  SCHEME_SUGGEST: { timeout: 45_000, maxRetries: 2 },
  PHOTO_MATCH: { timeout: 90_000, maxRetries: 1 },
  NOTE_STRUCTURE: { timeout: 45_000, maxRetries: 2 },
  BRIEF_WRITE: { timeout: 45_000, maxRetries: 2 },
  ASK_ROUTE: { timeout: 30_000, maxRetries: 1 },
} as const satisfies Record<AiPurpose, { timeout: number; maxRetries: number }>;
/** Re-runs a declined request on Anthropic's recommended fallback model, server-side. */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

type CreateParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
/** The slice of the SDK client this provider uses (lets tests pass a stub; tests never call the real API). */
export interface MessagesClient {
  beta: {
    messages: {
      create(params: CreateParams, options?: { timeout?: number; maxRetries?: number }): Promise<Anthropic.Beta.Messages.BetaMessage>;
    };
  };
}

type UsageLike = {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
};

/**
 * Tokens actually used: the sum over usage.iterations when present (a declined hop + the fallback, compaction …),
 * else the top-level usage. Input includes cache reads and writes.
 */
function usageTotals(usage: (UsageLike & { iterations?: readonly UsageLike[] | null }) | null | undefined): { tokensIn: number; tokensOut: number } {
  const items: readonly UsageLike[] = usage?.iterations?.length ? usage.iterations : usage ? [usage] : [];
  let tokensIn = 0;
  let tokensOut = 0;
  for (const u of items) {
    tokensIn += (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
    tokensOut += u.output_tokens ?? 0;
  }
  return { tokensIn, tokensOut };
}

export interface ClaudeAiOptions {
  db: DbOrTx;
  apiKey?: string;
  client?: MessagesClient;
}

function errorOutcome(e: unknown): { outcome: AiOutcome; code: string } {
  const name = (e as { name?: string })?.name ?? 'Error';
  if (e instanceof Anthropic.APIConnectionTimeoutError || name === 'APIConnectionTimeoutError') return { outcome: 'TIMEOUT', code: 'timeout' };
  if (e instanceof Anthropic.APIError) return { outcome: 'ERROR', code: `http_${e.status ?? 'unknown'}` };
  return { outcome: 'ERROR', code: name };
}

/**
 * Claude via the Anthropic SDK: structured JSON output (output_config.format), per-purpose timeout/retries (LIMITS),
 * every call logged with the model that actually answered and the real token usage.
 */
export class ClaudeAiProvider implements AiProvider {
  readonly name = 'anthropic';
  private readonly db: DbOrTx;
  private readonly client: MessagesClient;

  constructor(opts: ClaudeAiOptions) {
    this.db = opts.db;
    this.client = opts.client ?? new Anthropic({ apiKey: opts.apiKey });
  }

  private async call<T>(
    purpose: AiPurpose,
    model: string,
    effort: 'low' | 'medium' | 'high',
    system: string,
    content: Anthropic.Beta.Messages.BetaContentBlockParam[],
    jsonSchema: Record<string, unknown>,
    parse: ZodType<T>,
    ctx: AiCallContext | undefined,
  ): Promise<T> {
    const started = Date.now();
    let tokensIn = 0;
    let tokensOut = 0;
    let answeredBy: string = model;
    const log = (outcome: AiOutcome, errorCode: string | null = null) =>
      logAiCall(this.db, { purpose, provider: this.name, model: answeredBy, tokensIn, tokensOut, outcome, latencyMs: Date.now() - started, errorCode, ctx });
    let msg: Anthropic.Beta.Messages.BetaMessage;
    try {
      msg = await this.client.beta.messages.create({
        model,
        max_tokens: 16000,
        betas: [FALLBACK_BETA],
        fallbacks: 'default',
        system,
        output_config: { effort, format: { type: 'json_schema', schema: jsonSchema } },
        messages: [{ role: 'user', content }],
      }, LIMITS[purpose]);
    } catch (e) {
      const { outcome, code } = errorOutcome(e);
      await log(outcome, code);
      throw new AiError();
    }
    // After a server-side fallback the answering model differs from the one requested.
    if (typeof msg.model === 'string' && msg.model !== '') answeredBy = msg.model;
    ({ tokensIn, tokensOut } = usageTotals(msg.usage as Parameters<typeof usageTotals>[0]));
    if (msg.stop_reason === 'refusal') {
      await log('ERROR', 'refusal');
      throw new AiError();
    }
    const text = msg.content.find((b) => b.type === 'text');
    let parsed: T;
    try {
      if (!text || text.type !== 'text') throw new Error('no text');
      const r = parse.safeParse(JSON.parse(text.text));
      if (!r.success) throw new Error('schema');
      parsed = r.data;
    } catch {
      await log('INVALID_OUTPUT', msg.stop_reason ?? 'parse');
      throw new AiError();
    }
    await log('OK');
    return parsed;
  }

  async extractDocument(input: ExtractDocumentInput, ctx?: AiCallContext): Promise<ExtractDocumentResult> {
    const s = DOCUMENT_SCHEMAS[input.schemaName];
    const content: Anthropic.Beta.Messages.BetaContentBlockParam[] = input.images.map((img) =>
      img.mediaType === 'application/pdf'
        ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: img.dataBase64 } }
        : { type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.dataBase64 } },
    );
    content.push({
      type: 'text',
      text: `Read this ${s.label} (${input.purpose === 'REGISTRATION' ? 'customer registration' : input.purpose === 'LENDER_RECEIPT' ? 'a takeover from another lender' : input.purpose === 'PLEDGE_RECEIPT' ? 'gold MMGC pledged with a bank' : 'document upload'}). `
        + `Return each field exactly as printed. Dates as YYYY-MM-DD. Use null when a field is missing or unreadable. `
        + `confidence is 0 to 1: how sure you are the value is exactly right.`
        + (input.schemaName === 'LENDER_RECEIPT' ? ' Weights as plain numbers in grams, amounts as plain numbers in rupees, no symbols or commas.' : '')
        + (input.schemaName === 'AADHAAR_CARD' ? ' For aadhaarLast4 return ONLY the last 4 digits of the Aadhaar number, never the full number.' : ''),
    });
    return this.call(
      'DOCUMENT_EXTRACT', MODELS.documents, 'high',
      (input.schemaName === 'LENDER_RECEIPT' ? 'You read gold-loan receipts of other lenders for a gold-loan company.' : 'You read Indian KYC documents for a gold-loan company.') + ' A person checks every value you return before it is saved.',
      content, documentJsonSchema(input.schemaName), documentResultSchema(input.schemaName), ctx,
    ) as Promise<ExtractDocumentResult>;
  }

  async suggestColumnMapping(input: SuggestColumnMappingInput, ctx?: AiCallContext): Promise<SuggestColumnMappingResult> {
    const r = await this.call(
      'COLUMN_MAPPING', MODELS.mapping, 'medium',
      'You map spreadsheet columns from an Indian gold-loan company\'s Excel sheets to database fields. '
        + 'Sample values are masked (names as initials, ID digits as X). A person confirms every mapping.',
      [{
        type: 'text',
        text: `Target fields:\n${JSON.stringify(input.targetFields)}\n\nColumns with masked samples:\n`
          + JSON.stringify(input.headers.map((h) => ({ header: h, samples: input.maskedSamples[h] ?? [] })))
          + '\n\nFor every column give the best target field (or null if none fits), a confidence 0 to 1 and a short reason.',
      }],
      MAPPING_JSON_SCHEMA, mappingResultSchema, ctx,
    );
    return { mappings: normaliseMappings(input.headers, new Set(input.targetFields.map((f) => f.field)), r.mappings) };
  }

  async explainIssues(input: ExplainIssuesInput, ctx?: AiCallContext): Promise<ExplainIssuesResult> {
    // Defence in depth: examples should already be masked; mask their identifiers again before they leave.
    const groups = input.groups.map((g) => ({ ...g, examples: g.examples.map(maskIssueExample) }));
    return this.call(
      'ISSUE_EXPLAIN', MODELS.explain, 'low',
      'You explain data-import problems to office staff in plain English. Suggest a fix; never assume a value.',
      [{ type: 'text', text: `Issue groups:\n${JSON.stringify(groups)}\n\nOne short summary and suggested fix per code.` }],
      EXPLAIN_JSON_SCHEMA, explainResultSchema, ctx,
    );
  }

  async suggestScheme(input: SuggestSchemeInput, ctx?: AiCallContext): Promise<SuggestSchemeResult> {
    const r = await this.call(
      'SCHEME_SUGGEST', MODELS.schemes, 'low',
      'You help a gold-loan company match a loan imported from its Excel file to one of its interest schemes. Suggest only; '
        + 'a person decides. Pick a scheme code from the list, or null when none clearly fits. Never invent a code.',
      [{ type: 'text', text: `Loan (no personal data): ${JSON.stringify({ sheetRateBpsPerMonth: input.sheetRateBpsPerMonth, principalPaise: input.principalPaise })}\n`
        + `Schemes: ${JSON.stringify(input.schemes)}\n\nThe best-fitting scheme code (or null), a one-line reason and a confidence 0–1.` }],
      SUGGEST_SCHEME_JSON_SCHEMA, suggestSchemeResultSchema, ctx,
    );
    // A code that was not offered is no suggestion.
    return input.schemes.some((s) => s.code === r.schemeCode) ? r : { schemeCode: null, reason: r.reason, confidence: 0 };
  }

  async compareJewelPhotos(input: ComparePhotosInput, ctx?: AiCallContext): Promise<ComparePhotosResult> {
    const img = (i: AiImage): Anthropic.Beta.Messages.BetaContentBlockParam => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType as 'image/jpeg', data: i.dataBase64 } });
    const content: Anthropic.Beta.Messages.BetaContentBlockParam[] = [
      { type: 'text', text: `Reference photos (${input.reference.length}), taken when the gold was pledged:` }, ...input.reference.map(img),
      { type: 'text', text: `New photos (${input.current.length}), taken now:` }, ...input.current.map(img),
      { type: 'text', text: 'Are the jewels in the new photos the same jewels as in the reference photos? Compare design, shape, stones, chain pattern and marks; ignore lighting, angle and background. '
        + 'verdict SAME, DIFFERENT or UNSURE; confidence 0 to 1 in that verdict; a short note naming what matches or differs.' },
    ];
    return this.call('PHOTO_MATCH', MODELS.photos, 'high',
      'You compare photos of gold jewellery for a gold-loan company, to confirm the jewel returned is the jewel pledged. You only suggest; a person decides.',
      content, COMPARE_PHOTOS_JSON_SCHEMA, comparePhotosResultSchema, ctx);
  }

  async structureNote(input: StructureNoteInput, ctx?: AiCallContext): Promise<StructureNoteResult> {
    return this.call('NOTE_STRUCTURE', MODELS.notes, 'low',
      'You turn a gold-loan company staff member\'s spoken update (recognised as text; Tamil, English or mixed) into a short written case note in plain English. '
        + 'Only what was said: never invent an amount, a date or a step. A person checks every amount and date before it is saved.',
      [{ type: 'text', text: `Today is ${input.today}.\nSpoken update:\n${input.text}\n\n`
        + 'Return: note (English, 1–4 sentences); language of the update; amounts in rupees as plain numbers with what each is for; dates as YYYY-MM-DD (resolve "Friday" etc. from today) with what each is for; next steps.' }],
      STRUCTURE_NOTE_JSON_SCHEMA, structureNoteResultSchema, ctx);
  }

  async writeBrief(input: WriteBriefInput, ctx?: AiCallContext): Promise<WriteBriefResult> {
    return this.call('BRIEF_WRITE', MODELS.brief, 'low',
      'You write a gold-loan company\'s morning brief for its managing directors: short plain-English lines. You never see or write numbers: '
        + 'name each figure only by its placeholder, exactly like {{key}}. A line with any other digit is thrown away.',
      [{ type: 'text', text: `Brief for ${input.date}. Figures (placeholder → meaning):\n${input.figures.map((f) => `{{${f.key}}} → ${f.label}`).join('\n')}\n\nAbout 6–10 lines, most important first.` }],
      WRITE_BRIEF_JSON_SCHEMA, writeBriefResultSchema, ctx);
  }

  async routeQuestion(input: RouteQuestionInput, ctx?: AiCallContext): Promise<RouteQuestionResult> {
    return this.call('ASK_ROUTE', MODELS.ask, 'low',
      'You route a gold-loan company staff member\'s question (Tamil, English or mixed) to one read-only query from the list, with its arguments. '
        + 'If no query answers it, tool is null and reason says who to ask. Never invent a query. Dates as YYYY-MM-DD.',
      [{ type: 'text', text: `Today is ${input.today}.\nQueries:\n${input.tools.map((t) => `${t.name}(${t.args.join(', ')}): ${t.description}`).join('\n')}\n\nQuestion: ${input.question}` }],
      ROUTE_QUESTION_JSON_SCHEMA, routeQuestionResultSchema, ctx);
  }
}
