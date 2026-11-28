import Anthropic from '@anthropic-ai/sdk';
import type { DbOrTx } from '@mmgc/db';
import type { ZodType } from 'zod';
import { AiError } from './errors';
import { logAiCall, type AiOutcome, type AiPurpose } from './log';
import {
  EXPLAIN_JSON_SCHEMA, MAPPING_JSON_SCHEMA, documentJsonSchema, documentResultSchema, explainResultSchema, mappingResultSchema,
  normaliseMappings,
} from './schemas';
import {
  DOCUMENT_SCHEMAS, type AiCallContext, type AiProvider, type ExplainIssuesInput, type ExplainIssuesResult, type ExtractDocumentInput,
  type ExtractDocumentResult, type SuggestColumnMappingInput, type SuggestColumnMappingResult,
} from './types';

/** Spec §1: Opus for reading documents, Sonnet for import column mapping (and issue summaries). */
export const MODELS = {
  documents: 'claude-opus-5-5',
  mapping: 'claude-sonnet-5-5',
  explain: 'claude-sonnet-5-5',
} as const;

const TIMEOUT_MS = 60_000;
const MAX_RETRIES = 2;
/** Re-runs a declined request on Anthropic's recommended fallback model, server-side. */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

type CreateParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
/** The slice of the SDK client this provider uses (lets tests pass a stub; tests never call the real API). */
export interface MessagesClient {
  beta: { messages: { create(params: CreateParams): Promise<Anthropic.Beta.Messages.BetaMessage> } };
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

/** Claude via the Anthropic SDK: structured JSON output (output_config.format), 60 s timeout, 2 retries, every call logged. */
export class ClaudeAiProvider implements AiProvider {
  readonly name = 'anthropic';
  private readonly db: DbOrTx;
  private readonly client: MessagesClient;

  constructor(opts: ClaudeAiOptions) {
    this.db = opts.db;
    this.client = opts.client ?? new Anthropic({ apiKey: opts.apiKey, timeout: TIMEOUT_MS, maxRetries: MAX_RETRIES });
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
    const log = (outcome: AiOutcome, errorCode: string | null = null) =>
      logAiCall(this.db, { purpose, provider: this.name, model, tokensIn, tokensOut, outcome, latencyMs: Date.now() - started, errorCode, ctx });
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
      });
    } catch (e) {
      const { outcome, code } = errorOutcome(e);
      await log(outcome, code);
      throw new AiError();
    }
    tokensIn = msg.usage?.input_tokens ?? 0;
    tokensOut = msg.usage?.output_tokens ?? 0;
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
      text: `Read this ${s.label} (${input.purpose === 'REGISTRATION' ? 'customer registration' : 'document upload'}). `
        + `Return each field exactly as printed. Dates as YYYY-MM-DD. Use null when a field is missing or unreadable. `
        + `confidence is 0 to 1: how sure you are the value is exactly right.`
        + (input.schemaName === 'AADHAAR_CARD' ? ' For aadhaarLast4 return ONLY the last 4 digits of the Aadhaar number, never the full number.' : ''),
    });
    return this.call(
      'DOCUMENT_EXTRACT', MODELS.documents, 'high',
      'You read Indian KYC documents for a gold-loan company. A person checks every value you return before it is saved.',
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
    return this.call(
      'ISSUE_EXPLAIN', MODELS.explain, 'low',
      'You explain data-import problems to office staff in plain English. Suggest a fix; never assume a value.',
      [{ type: 'text', text: `Issue groups:\n${JSON.stringify(input.groups)}\n\nOne short summary and suggested fix per code.` }],
      EXPLAIN_JSON_SCHEMA, explainResultSchema, ctx,
    );
  }
}
