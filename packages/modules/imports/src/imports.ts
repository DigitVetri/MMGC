// Owner: T5 (Importer).
import { createHash, randomUUID } from 'node:crypto';
import type { S3Client } from '@aws-sdk/client-s3';
import { AiError, maskIssueExample, maskSample, maskSamples, type AiProvider } from '@mmgc/ai';
import { CID_COUNTER, assertDedupeBudget, ensureCidCounterAbove, lockIdentityVault, vaultAad } from '@mmgc/customers';
import {
  alias, and, asc, branches, concerns, count, customerEvents, customerPhones, customers, desc, eq, importBatches, importIssues,
  importMappingTemplates, importRows, inArray, isNotNull, isNull, isUniqueViolation, kycSecrets, loanEvents, loans, sql, staff,
  staffAliases, type DbOrTx, type Tx,
} from '@mmgc/db';
import {
  IMPORT_ISSUE_SEVERITIES, LOAN_TYPES, isIsoDate, isUuid, normaliseName, openingBalancePayloadSchema, parseCid, todayIST,
  type ImportBatchStatus, type ImportIssueSeverity, type LoanType,
} from '@mmgc/domain';
import {
  ConflictError, NotFoundError, StaleEditError, ValidationError, assertCan, decryptSecret, encryptSecret, ensureBucket, filesBucket,
  createActionItem, deleteObjects, getObjectBytes, getSetting, lookupHash, parseInput, putObject, recordAudit, scrubText, type Actor,
} from '@mmgc/platform';
import { z } from 'zod';
import { loanKey, runChecks, type CheckOutput, type IssueSuggestion, type MappingOptions, type NormalisedLoan, type StoredMapping, type SubtotalCheck } from './checks';
import { scanWorkbook, type SheetLayout, type WorkbookScan } from './detect';
import { buildReportWorkbook } from './export';
import { ISSUE_CODES, type IssueCode, type IssueCodeInfo } from './issue-codes';
import { buildCommitPlan, type IssueResolution, type PlannedCustomer } from './plan';
import { UnreadableFileError, detectFileKind, type FileKind } from './reader';
import { normaliseHeader, suggestByRules } from './synonyms';
import {
  IMPORT_TARGET_FIELDS, importCellAad, type ColumnMapping, type CommitResult, type DetectedSheet, type ImportBatchSummary,
  type ImportIssueRow, type ImportReport, type ImportTargetField, type ImportTotals, type MappingSuggestion,
} from './types';

export const IMPORT_MAX_BYTES = 20 * 1024 * 1024;
export const IMPORT_MIME_TYPES = {
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'text/csv': 'csv',
} as const;

/** S3 key of an uploaded import file (imports/ prefix, SSE). */
export const importS3Key = (batchId: string, ext: 'xlsx' | 'csv') => `imports/${batchId}.${ext}`;

// ------------------------------------------------------------------ stored shapes (jsonb, owned by this module)

/** import_batches.sheets */
interface StoredSheets {
  v: 1; kind: FileKind; date1904: boolean; layouts: SheetLayout[]; unreadable: WorkbookScan['unreadable'];
  /** Masked samples per sheet/header (maskSamples), taken at upload so pages never re-read the file. */
  samples?: Record<string, Record<string, string[]>>;
}

interface TotalsJson {
  customers: number;
  loans: number;
  byType: Record<LoanType, { loans: number; principalPaise: string; pendingPrincipalPaise: string; pendingInterestPaise: string }>;
  perCustomerPaise: Record<string, string>;
}
interface SubtotalCheckJson { sheet: string; rowNumber: number; cid: string | null; field: string; column: string; sheetPaise: string; computedPaise: string }
type Explanation = ImportReport['explanations'][number];
/** import_batches.totals */
interface StoredTotals {
  v: 1;
  totals: TotalsJson;
  subtotalChecks: SubtotalCheckJson[];
  rows: { data: number; subtotal: number; ignored: number };
}
/** import_batches.committed_totals */
interface StoredCommitted {
  perCustomerPaise: Record<string, string>;
  mismatches: { cid: string; sheetPaise: string; dbPaise: string }[];
  customersCreated: number; loansCreated: number; aliasesCreated: number; checkedAt: string;
  aliasConflicts?: { alias: string; existingStaffName: string; chosenStaffName: string }[];
}

const toTotalsJson = (t: ImportTotals): TotalsJson => ({
  customers: t.customers,
  loans: t.loans,
  byType: Object.fromEntries(LOAN_TYPES.map((k) => [k, {
    loans: t.byType[k].loans, principalPaise: t.byType[k].principalPaise.toString(),
    pendingPrincipalPaise: t.byType[k].pendingPrincipalPaise.toString(), pendingInterestPaise: t.byType[k].pendingInterestPaise.toString(),
  }])) as TotalsJson['byType'],
  perCustomerPaise: Object.fromEntries(Object.entries(t.perCustomerPaise).map(([k, v]) => [k, v.toString()])),
});
const fromTotalsJson = (t: TotalsJson): ImportTotals => ({
  customers: t.customers,
  loans: t.loans,
  byType: Object.fromEntries(LOAN_TYPES.map((k) => [k, {
    loans: t.byType[k]?.loans ?? 0, principalPaise: BigInt(t.byType[k]?.principalPaise ?? '0'),
    pendingPrincipalPaise: BigInt(t.byType[k]?.pendingPrincipalPaise ?? '0'), pendingInterestPaise: BigInt(t.byType[k]?.pendingInterestPaise ?? '0'),
  }])) as ImportTotals['byType'],
  perCustomerPaise: Object.fromEntries(Object.entries(t.perCustomerPaise).map(([k, v]) => [k, BigInt(v)])),
});


// ------------------------------------------------------------------ helpers

type BatchRow = typeof importBatches.$inferSelect;
const ENTITY = 'import_batch';
const EDITABLE: ImportBatchStatus[] = ['DRAFT', 'MAPPED', 'CHECKED', 'FAILED'];

async function loadBatch(db: DbOrTx, batchId: string, opts: { lock?: boolean; noWait?: boolean } = {}): Promise<BatchRow> {
  if (!isUuid(batchId)) throw new NotFoundError('This import was not found.');
  const q = db.select().from(importBatches).where(eq(importBatches.id, batchId));
  let rows: BatchRow[];
  try {
    rows = opts.lock ? await q.for('update', opts.noWait ? { noWait: true } : undefined) : await q;
  } catch (e) {
    if (pgCode(e) === '55P03') throw new ConflictError('This import is being committed or tried right now. Wait until that finishes, then try again.');
    throw e;
  }
  const [b] = rows;
  if (!b) throw new NotFoundError('This import was not found.');
  return b;
}

const storedSheets = (b: BatchRow): StoredSheets => {
  const s = b.sheets as StoredSheets | null;
  if (!s || s.v !== 1) throw new ConflictError('This import was saved by an older version. Upload the file again.');
  return s;
};
const storedMapping = (b: BatchRow): StoredMapping | null => (b.mapping as StoredMapping | null) ?? null;
const storedTotals = (b: BatchRow): StoredTotals | null => (b.totals as StoredTotals | null) ?? null;

/** m7: what a batch whose file and rows were cleared after the retention period says when someone opens it again. */
const PURGED_MESSAGE = 'This import was cleared after the retention period. Upload the file again.';

async function fileBytes(s3: S3Client, b: BatchRow): Promise<Uint8Array> {
  let stored: Uint8Array;
  try {
    stored = await getObjectBytes(s3, filesBucket(), b.s3Key);
  } catch (e) {
    if (e instanceof Error && e.name === 'NoSuchKey') throw new ConflictError(PURGED_MESSAGE);
    throw e;
  }
  return openImportFile(stored, b.id);
}

function scanOf(s: StoredSheets): WorkbookScan {
  return { layouts: s.layouts, unreadable: s.unreadable, date1904: s.date1904, samples: {} };
}

const statusError = (b: BatchRow, what: string) => {
  switch (b.status) {
    case 'COMMITTED': return new ConflictError('This import is already committed. Nothing more can change.');
    case 'ACCEPTED': return new ConflictError(`This import was already accepted, so you cannot ${what}.`);
    default: return new ConflictError(`This import is not ready to ${what} yet.`);
  }
};

const ctxOf = (actor: Actor, batchId: string) => ({ actorStaffId: actor.staffId, entityType: ENTITY, entityId: batchId });

/** AAD binding a stored import file to its batch. */
export const importFileAad = (batchId: string) => `import-file:${batchId}`;
const SEALED_PREFIX = 'MMGC-IMPORT-1\n';

/** The bytes as stored: a marker line + encryptSecret(base64(file), importFileAad(batchId)). */
export function sealImportFile(bytes: Uint8Array, batchId: string): Uint8Array {
  return new TextEncoder().encode(SEALED_PREFIX + encryptSecret(Buffer.from(bytes).toString('base64'), importFileAad(batchId)));
}

export function openImportFile(stored: Uint8Array, batchId: string): Uint8Array {
  const text = new TextDecoder().decode(stored);
  if (!text.startsWith(SEALED_PREFIX)) throw new ConflictError('The stored import file is not in the expected sealed form. Upload the file again.');
  return new Uint8Array(Buffer.from(decryptSecret(text.slice(SEALED_PREFIX.length), importFileAad(batchId)), 'base64'));
}

function pgCode(e: unknown): string | undefined {
  for (let cur: unknown = e, i = 0; i < 5 && typeof cur === 'object' && cur !== null; i++) {
    const c = (cur as { code?: unknown }).code;
    if (typeof c === 'string') return c;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function headersSignature(headers: string[]): string {
  return createHash('sha256').update([...headers].map(normaliseHeader).sort().join('\u0001')).digest('hex');
}

function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function unreadable(e: unknown): never {
  if (e instanceof UnreadableFileError) throw new ValidationError(e.message, { file: e.message });
  throw e;
}

// ------------------------------------------------------------------ upload + detection

/** Pure: header row (not always row 1), merged cells, spacer rows, subtotal rows. */
export function detectSheets(bytes: Uint8Array, _mime: string): DetectedSheet[] {
  const kind = fileKindOrThrow(bytes);
  try {
    return scanWorkbook(bytes, kind).layouts.map(({ sheet, headerRow, headers, dataRowCount }) => ({ sheet, headerRow, headers, dataRowCount }));
  } catch (e) {
    return unreadable(e);
  }
}

function fileKindOrThrow(bytes: Uint8Array): FileKind {
  const kind = detectFileKind(bytes);
  if (kind === 'xls') throw new ValidationError('This is an old Excel (.xls) file. Open it in Excel, save it as .xlsx (Excel Workbook) and upload that.', { file: 'Save the file as .xlsx' });
  if (!kind) throw new ValidationError('Upload an Excel .xlsx file or a .csv file.', { file: 'Upload an .xlsx or .csv file' });
  return kind;
}

const cleanFileName = (name: string) => {
  const base = name.replace(/\\/g, '/').split('/').pop() ?? '';
  // Drop control characters (code points below 32).
  const t = [...base].filter((ch) => ch.charCodeAt(0) >= 32).join('').trim().slice(0, 200);
  return t || 'upload';
};

/**
 * import.run: stores the file, creates the batch (DRAFT), detects sheets/headers. The same file (sha256) returns the
 * existing batch instead (`existing: true`). Audit 'import.uploaded'.
 */
export async function createImportBatch(
  db: DbOrTx, s3: S3Client, actor: Actor, file: { bytes: Uint8Array; name: string; mime: string },
): Promise<{ batchId: string; existing: boolean }> {
  assertCan(actor, 'import.run');
  if (file.bytes.length === 0) throw new ValidationError('The file is empty.', { file: 'The file is empty' });
  if (file.bytes.length > IMPORT_MAX_BYTES) throw new ValidationError('The file is larger than 20 MB. Remove sheets you do not need, or split it, and upload again.', { file: 'Larger than 20 MB' });
  const kind = fileKindOrThrow(file.bytes);
  const hash = sha256(file.bytes);
  const [same] = await db.select({ id: importBatches.id }).from(importBatches).where(eq(importBatches.fileSha256, hash));
  if (same) return { batchId: same.id, existing: true };
  let scan: WorkbookScan;
  try {
    scan = scanWorkbook(file.bytes, kind, { samples: 8 });
  } catch (e) {
    return unreadable(e);
  }
  if (scan.layouts.length === 0) {
    throw new ValidationError('No sheet in this file has a header row (CID, Sub head, Pending principal …). Check you chose the right file.', { file: 'No header row found' });
  }
  const id = randomUUID();
  const mime = kind === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv';
  const key = importS3Key(id, kind);
  const bucket = filesBucket();
  await ensureBucket(s3, bucket);
  // The file is sealed in the app (AES-256-GCM, AAD bound to the batch) before it leaves for S3 / SeaweedFS.
  await putObject(s3, bucket, key, sealImportFile(file.bytes, id), 'application/octet-stream');
  const samples = Object.fromEntries(Object.entries(scan.samples).map(([sheet, cols]) => [sheet, maskSamples(cols, 5)]));
  const sheets: StoredSheets = { v: 1, kind, date1904: scan.date1904, layouts: scan.layouts, unreadable: scan.unreadable, samples };
  const fileName = cleanFileName(file.name);
  try {
    await db.transaction(async (tx) => {
      await tx.insert(importBatches).values({
        id, fileName, fileSha256: hash, s3Key: key, mime, sizeBytes: file.bytes.length, status: 'DRAFT', sheets, uploadedBy: actor.staffId,
      });
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'import.uploaded', entityType: ENTITY, entityId: id, ip: actor.ip,
        after: { fileName, sizeBytes: file.bytes.length, sheets: scan.layouts.map((l) => ({ sheet: l.sheet, rows: l.dataRowCount })) },
      });
    });
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    const [other] = await db.select({ id: importBatches.id }).from(importBatches).where(eq(importBatches.fileSha256, hash));
    if (other) return { batchId: other.id, existing: true };
    throw e;
  }
  return { batchId: id, existing: false };
}

// ------------------------------------------------------------------ mapping

/** A header as the AI may see it: digit runs → X; on a weak header row, words → initials too (made unique). */
function aiSafeHeader(header: string, lowConfidence: boolean, index: number): string {
  const masked = lowConfidence ? maskSample(header, 'TEXT') : header.replace(/\d{4,}/g, (m) => 'X'.repeat(m.length));
  return masked === header || !lowConfidence ? masked : `${masked} (#${index + 1})`;
}

const TARGET_FIELD_NAMES = IMPORT_TARGET_FIELDS.map((f) => f.field) as [ImportTargetField, ...ImportTargetField[]];
const fieldLabel = (f: ImportTargetField) => IMPORT_TARGET_FIELDS.find((x) => x.field === f)?.description ?? f;

/** Rules first, then a saved template, then AI (headers + maskSamples only) when `ai` is non-null. Nothing saved. */
export async function suggestImportMapping(db: DbOrTx, s3: S3Client, ai: AiProvider | null, actor: Actor, batchId: string): Promise<MappingSuggestion[]> {
  assertCan(actor, 'import.run');
  const b = await loadBatch(db, batchId);
  const stored = storedSheets(b);
  // Masked samples were taken at upload (never re-read the file here); older batches fall back to a scan.
  const storedSamples = stored.samples ?? (ai ? maskedSamplesFromScan(scanWorkbook(await fileBytes(s3, b), stored.kind, { samples: 8 })) : {});
  const templates = await db.select().from(importMappingTemplates).orderBy(desc(importMappingTemplates.updatedAt));
  const out: MappingSuggestion[] = [];
  for (const layout of stored.layouts) {
    const signature = new Set(layout.headers.map(normaliseHeader));
    let fromTemplate: { name: string; map: Record<string, ImportTargetField | null> } | null = null;
    for (const t of templates) {
      for (const m of Object.values(t.mapping as ColumnMapping)) {
        const keys = Object.keys(m).map(normaliseHeader);
        if (keys.length === signature.size && keys.every((k) => signature.has(k))) {
          fromTemplate = { name: t.name, map: Object.fromEntries(Object.entries(m).map(([h, f]) => [normaliseHeader(h), f])) };
          break;
        }
      }
      if (fromTemplate) break;
    }
    if (fromTemplate) {
      for (const header of layout.headers) {
        const field = fromTemplate.map[normaliseHeader(header)] ?? null;
        out.push({ sheet: layout.sheet, header, field, confidence: 1, source: 'TEMPLATE', reason: `From the saved mapping "${fromTemplate.name}"` });
      }
      continue;
    }
    const rules = suggestByRules(layout.sheet, layout.headers);
    const open = rules.filter((r) => r.field === null && r.source === 'NONE' && !/already used/.test(r.reason));
    if (ai && open.length > 0) {
      const taken = new Set(rules.map((r) => r.field).filter(Boolean));
      const samples = storedSamples[layout.sheet] ?? {};
      const headers = open.map((r) => r.header);
      // Headers can be data when the header row was a weak guess: digit runs are masked always, and words too then.
      const lowConfidence = rules.filter((r) => r.source === 'RULE').length < 2;
      const sent = headers.map((h, i) => aiSafeHeader(h, lowConfidence, i));
      try {
        const res = await ai.suggestColumnMapping({
          headers: sent,
          maskedSamples: Object.fromEntries(headers.map((h, i) => [sent[i]!, samples[h] ?? []])),
          targetFields: IMPORT_TARGET_FIELDS.filter((f) => !taken.has(f.field)).map((f) => ({ field: f.field, description: f.description })),
        }, ctxOf(actor, batchId));
        for (const [i, m] of res.mappings.entries()) {
          const at = sent.indexOf(m.header);
          const header = headers[at >= 0 ? at : i];
          const target = rules.find((r) => r.header === header && r.field === null);
          if (!target) continue;
          const field = TARGET_FIELD_NAMES.includes(m.field as ImportTargetField) ? (m.field as ImportTargetField) : null;
          if (!field) {
            target.reason = 'Neither the known header names nor the AI found a field for this column. Choose one, or leave it out.';
            continue;
          }
          if (taken.has(field)) {
            target.reason = `The AI suggested ${fieldLabel(field)}, but another column already uses it. Choose one.`;
            continue;
          }
          taken.add(field);
          Object.assign(target, { field, source: 'AI', confidence: Math.max(0, Math.min(1, m.confidence)), reason: `AI suggestion: ${m.reason}`.slice(0, 300) });
        }
      } catch (e) {
        if (!(e instanceof AiError)) throw e;
        for (const r of open) r.reason = 'The AI could not suggest a field just now. Choose one by hand, or leave the column out.';
      }
    }
    out.push(...rules);
  }
  return out;
}

const isoDateOrNull = z.union([z.string().refine(isIsoDate, 'Enter the date as YYYY-MM-DD'), z.null()]);
const confirmSchema = z.object({
  batchId: z.string().refine(isUuid, 'Unknown import'),
  expectedVersion: z.number().int().min(1),
  columns: z.record(z.string(), z.record(z.string(), z.enum(TARGET_FIELD_NAMES).nullable())),
  templateName: z.string().trim().max(80, 'Keep the template name under 80 characters').optional().transform((v) => (v ? v : undefined)),
  options: z.object({
    asOfDate: isoDateOrNull.default(null),
    defaultBranchCode: z.string().trim().max(20).nullable().default(null),
    defaultConcernCode: z.string().trim().max(10).nullable().default(null),
    defaultLoanType: z.enum(LOAN_TYPES).nullable().default(null),
  }).default({ asOfDate: null, defaultBranchCode: null, defaultConcernCode: null, defaultLoanType: null }),
});

/** The sheets of a confirmed mapping that are imported (at least one column mapped to a field). */
const columns_ = (all: Record<string, Record<string, ImportTargetField | null>>) =>
  Object.fromEntries(Object.entries(all).filter(([, m]) => Object.values(m).some((f) => f)));

/** A person confirms the mapping -> MAPPED. Optionally saves it as a named template. */
export async function saveImportMapping(
  db: DbOrTx, actor: Actor, batchId: string, mapping: ColumnMapping, expectedVersion: number, opts?: { templateName?: string },
): Promise<void> {
  const b = await loadBatch(db, batchId);
  const previous = storedMapping(b)?.options;
  await confirmImportMapping(db, actor, { batchId, columns: mapping, expectedVersion, templateName: opts?.templateName, options: previous });
}

/**
 * The full confirm step (what the screen calls): the column mapping plus the choices a person makes for values the
 * sheet does not carry — balances as-of date, default branch, and (only if chosen) a default concern / loan type.
 * Every column of an imported sheet must be given a field or "do not import"; a field can be used once per sheet.
 */
export async function confirmImportMapping(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'import.run');
  const v = parseInput(confirmSchema, input);
  const options: MappingOptions = v.options;
  await db.transaction(async (tx) => {
    const b = await loadBatch(tx, v.batchId, { lock: true });
    if (!EDITABLE.includes(b.status)) throw statusError(b, 'change the mapping');
    if (b.version !== v.expectedVersion) throw new StaleEditError();
    const stored = storedSheets(b);
    const errors: Record<string, string> = {};
    let included = 0;
    for (const [sheet, map] of Object.entries(v.columns)) {
      const layout = stored.layouts.find((l) => l.sheet === sheet);
      if (!layout) throw new ValidationError(`Sheet "${sheet}" is not in this file.`);
      if (!Object.values(map).some((f) => f)) continue;
      included++;
      const missing = layout.headers.filter((h) => !(h in map));
      if (missing.length) errors[sheet] = `Choose a field, or "Do not import", for every column of sheet "${sheet}" (missing: ${missing.slice(0, 5).join(', ')}).`;
      const unknown = Object.keys(map).filter((h) => !layout.headers.includes(h));
      if (unknown.length) throw new ValidationError(`Column "${unknown[0]}" is not on sheet "${sheet}". Reload the page.`);
      const seen = new Map<ImportTargetField, string>();
      for (const [h, f] of Object.entries(map)) {
        if (!f) continue;
        const other = seen.get(f);
        if (other) errors[`${sheet}.${h}`] = `"${other}" and "${h}" on sheet "${sheet}" are both mapped to ${fieldLabel(f)}. Choose one.`;
        else seen.set(f, h);
      }
    }
    if (included === 0) throw new ValidationError('Map the columns of at least one sheet to import.');
    if (Object.keys(errors).length) throw new ValidationError(Object.values(errors)[0]!, errors);
    if (options.asOfDate && options.asOfDate > todayIST()) throw new ValidationError('The balances-as-of date cannot be in the future.', { asOfDate: 'Cannot be in the future' });
    // Minor 8: customers are never placed in the importing person's branch by default; with no branch column the
    // person chooses the branch (with D1 scoping, a wrong branch would hide the customers from their real branch).
    const branchMapped = Object.values(columns_(v.columns)).some((m) => Object.values(m).includes('branch'));
    if (!branchMapped && !options.defaultBranchCode) {
      const msg = 'Choose the branch for these customers: no column of the sheet gives a branch.';
      throw new ValidationError(msg, { defaultBranchCode: msg });
    }
    if (options.defaultBranchCode) {
      const [br] = await tx.select({ id: branches.id }).from(branches).where(eq(branches.code, options.defaultBranchCode));
      if (!br) throw new ValidationError('Choose a branch that is set up.', { defaultBranchCode: 'Unknown branch' });
    }
    if (options.defaultConcernCode) {
      const [c] = await tx.select({ id: concerns.id }).from(concerns).where(eq(concerns.code, options.defaultConcernCode));
      if (!c) throw new ValidationError('Choose a concern that is set up.', { defaultConcernCode: 'Unknown concern' });
    }
    const columns: ColumnMapping = Object.fromEntries(Object.entries(v.columns).filter(([, m]) => Object.values(m).some((f) => f)));
    let templateId: string | null = b.mappingTemplateId;
    if (v.templateName) {
      const signature = headersSignature(Object.values(columns).flatMap((m) => Object.keys(m)));
      const [t] = await tx.insert(importMappingTemplates)
        .values({ name: v.templateName, headersSignature: signature, mapping: columns, createdBy: actor.staffId })
        .onConflictDoUpdate({ target: importMappingTemplates.name, set: { headersSignature: signature, mapping: columns } })
        .returning({ id: importMappingTemplates.id });
      templateId = t!.id;
    }
    const mapping: StoredMapping = { columns, options };
    await tx.update(importBatches).set({ mapping, mappingTemplateId: templateId, status: 'MAPPED', version: b.version + 1, failure: null })
      .where(eq(importBatches.id, b.id));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'import.mapped', entityType: ENTITY, entityId: b.id, ip: actor.ip,
      after: {
        sheets: Object.keys(columns), fieldsMapped: Object.values(columns).reduce((a, m) => a + Object.values(m).filter(Boolean).length, 0),
        templateName: v.templateName ?? null, asOfDate: options.asOfDate, defaultBranchCode: options.defaultBranchCode,
        defaultConcernCode: options.defaultConcernCode, defaultLoanType: options.defaultLoanType,
      },
    });
  });
}

// ------------------------------------------------------------------ checks

const resolutionKey = (i: { code: string; sheet: string | null; rowNumber: number | null; column: string | null; suggestion: unknown }) => {
  const s = (i.suggestion ?? {}) as IssueSuggestion;
  if (s.scope === 'STAFF') return `${i.code}|${s.staffNameNormalised ?? ''}`;
  return `${i.code}|${i.sheet ?? ''}|${i.rowNumber ?? ''}|${i.column ?? ''}|${s.cid ?? ''}`;
};

async function checkContext(db: DbOrTx, batchId: string) {
  const [concernRows, branchRows, staffRows, aliasRows, cidRows, loanRows, aadhaarRows, panRows, phoneRows, limits] = await Promise.all([
    db.select({ code: concerns.code, name: concerns.name }).from(concerns).where(eq(concerns.active, true)),
    db.select({ code: branches.code, name: branches.name }).from(branches).where(eq(branches.active, true)),
    db.select({ id: staff.id, name: staff.name }).from(staff),
    db.select({ aliasNormalised: staffAliases.aliasNormalised, staffId: staffAliases.staffId }).from(staffAliases),
    db.select({ cid: customers.cid }).from(customers),
    db.select({ code: concerns.code, subHead: loans.subHead }).from(loans).innerJoin(concerns, eq(concerns.id, loans.concernId)),
    db.select({ hash: kycSecrets.lookupHash, cid: customers.cid }).from(kycSecrets).innerJoin(customers, eq(customers.id, kycSecrets.customerId))
      .where(and(eq(kycSecrets.kind, 'AADHAAR'), isNull(kycSecrets.supersededAt))),
    db.select({ hash: kycSecrets.lookupHash, cid: customers.cid }).from(kycSecrets).innerJoin(customers, eq(customers.id, kycSecrets.customerId))
      .where(and(eq(kycSecrets.kind, 'PAN'), isNull(kycSecrets.supersededAt))),
    db.select({ hash: customerPhones.phoneHash, cid: customers.cid }).from(customerPhones).innerJoin(customers, eq(customers.id, customerPhones.customerId)),
    getSetting(db, 'customers.limits'),
  ]);
  return {
    batchId,
    today: todayIST(),
    concerns: concernRows,
    branches: branchRows,
    staff: staffRows,
    aliases: aliasRows,
    existingCids: new Set(cidRows.map((r) => r.cid)),
    existingLoanKeys: new Set(loanRows.map((r) => loanKey(r.code, r.subHead))),
    existingAadhaarHashes: new Map(aadhaarRows.map((r) => [r.hash, r.cid])),
    existingPanHashes: new Map(panRows.map((r) => [r.hash, r.cid])),
    existingPhoneHashes: new Map(phoneRows.map((r) => [r.hash, r.cid])),
    hashAadhaar: (v: string) => lookupHash('AADHAAR', v),
    hashPan: (v: string) => lookupHash('PAN', v),
    hashPhone: (v: string) => lookupHash('PHONE', v),
    maxPhones: limits.phonesPerCustomer,
    encryptCell: (value: string, rowIndex: number, field: ImportTargetField) => encryptSecret(value, importCellAad(batchId, rowIndex, field)),
  };
}

/** Issues that name a customer already holding one of the sheet's numbers (m10: counted as duplicate lookups). */
const ALREADY_REGISTERED_ISSUES: ReadonlySet<string> = new Set(['AADHAAR_ALREADY_REGISTERED', 'PAN_ALREADY_REGISTERED', 'PHONE_ALREADY_REGISTERED']);

/** Parses every row, runs every local rule check, writes import_rows + import_issues + totals -> CHECKED. */
export async function runImportChecks(db: DbOrTx, s3: S3Client, actor: Actor, batchId: string): Promise<ImportReport> {
  assertCan(actor, 'import.run');
  const b = await loadBatch(db, batchId);
  if (!EDITABLE.includes(b.status) || b.status === 'DRAFT') {
    if (b.status === 'DRAFT') throw new ValidationError('Confirm the column mapping first.');
    throw statusError(b, 'run the checks again');
  }
  const mapping = storedMapping(b)!;
  const stored = storedSheets(b);
  // m10: a check run says which customers already hold the sheet's numbers, so a crafted sheet could probe for people:
  // each run uses the same hourly duplicate-check budget as registration and is audited like a lookup (below).
  await assertDedupeBudget(db, actor);
  const bytes = await fileBytes(s3, b);
  const ctx = await checkContext(db, b.id);
  let out: CheckOutput;
  try {
    out = runChecks({ bytes, kind: stored.kind, scan: scanOf(stored), mapping, ctx });
  } catch (e) {
    return unreadable(e);
  }
  const rowsByKind = {
    data: out.rows.filter((r) => r.kind === 'DATA').length,
    subtotal: out.rows.filter((r) => r.kind === 'SUBTOTAL').length,
    ignored: out.rows.filter((r) => r.kind === 'IGNORED').length,
  };
  await db.transaction(async (tx) => {
    const locked = await loadBatch(tx, b.id, { lock: true });
    if (locked.version !== b.version) throw new StaleEditError();
    const previous = await tx.select({
      code: importIssues.code, sheet: importIssues.sheet, rowNumber: importIssues.rowNumber, column: importIssues.column,
      suggestion: importIssues.suggestion, resolution: importIssues.resolution, resolvedBy: importIssues.resolvedBy, resolvedAt: importIssues.resolvedAt,
    }).from(importIssues).where(and(eq(importIssues.batchId, b.id), isNotNull(importIssues.resolution)));
    const kept = new Map(previous.map((p) => [resolutionKey(p), p]));
    await tx.delete(importIssues).where(eq(importIssues.batchId, b.id));
    await tx.delete(importRows).where(eq(importRows.batchId, b.id));
    const rowIds = new Map<string, string>();
    for (const part of chunks(out.rows, 500)) {
      const inserted = await tx.insert(importRows).values(part.map((r) => ({
        batchId: b.id, sheet: r.sheet, rowNumber: r.rowNumber, kind: r.kind, raw: r.raw,
        normalised: r.normalised ?? r.subtotal ?? { rowIndex: r.rowIndex, ignored: true }, cid: r.cid, subHead: r.subHead,
      }))).returning({ id: importRows.id, sheet: importRows.sheet, rowNumber: importRows.rowNumber });
      for (const i of inserted) rowIds.set(`${i.sheet}|${i.rowNumber}`, i.id);
    }
    for (const part of chunks(out.issues, 500)) {
      await tx.insert(importIssues).values(part.map((i) => {
        const prev = kept.get(resolutionKey(i));
        const allowed = prev ? resolutionAllowed(i.code, i.severity, i.suggestion, prev.resolution as IssueResolution) : false;
        return {
          batchId: b.id, rowId: i.sheet && i.rowNumber && i.suggestion.scope === 'ROW' ? rowIds.get(`${i.sheet}|${i.rowNumber}`) ?? null : null,
          severity: i.severity, code: i.code, sheet: i.sheet, rowNumber: i.rowNumber, column: i.column, message: i.message.slice(0, 1000),
          suggestion: i.suggestion, resolution: allowed ? prev!.resolution : null, resolvedBy: allowed ? prev!.resolvedBy : null, resolvedAt: allowed ? prev!.resolvedAt : null,
        };
      }));
    }
    const totals: StoredTotals = {
      v: 1, totals: toTotalsJson(out.totals), rows: rowsByKind,
      subtotalChecks: out.subtotalChecks.map((c: SubtotalCheck) => ({ ...c, sheetPaise: c.sheetPaise.toString(), computedPaise: c.computedPaise.toString() })),
    };
    await tx.update(importBatches).set({ status: 'CHECKED', checkedAt: new Date(), totals, explanations: null, version: locked.version + 1, failure: null })
      .where(eq(importBatches.id, b.id));
    const bySeverity = Object.fromEntries(IMPORT_ISSUE_SEVERITIES.map((s) => [s, out.issues.filter((i) => i.severity === s).length]));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'import.checked', entityType: ENTITY, entityId: b.id, ip: actor.ip,
      after: { rows: rowsByKind, issues: bySeverity, customers: out.totals.customers, loans: out.totals.loans },
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'customers.dedupe_lookup', entityType: ENTITY, entityId: b.id, ip: actor.ip,
      after: { via: 'IMPORT_CHECK', candidates: out.issues.filter((i) => ALREADY_REGISTERED_ISSUES.has(i.code)).length },
    });
  });
  return getImportReport(db, actor, b.id);
}

// ------------------------------------------------------------------ AI explanations

/** Masked, data-free examples for the AI: position and the rule's fixed description, never cell values. */
/** Sheet names (which can be anything a person typed) are replaced by their position; headers have digit runs masked. */
function issueExamples(code: IssueCode, rows: { sheet: string | null; rowNumber: number | null; column: string | null }[], sheetIndex: (s: string) => number): string[] {
  const about = ISSUE_CODES[code]?.about ?? code;
  return rows.slice(0, 3).map((r) => maskIssueExample([
    r.sheet ? `sheet ${sheetIndex(r.sheet)}` : null, r.rowNumber ? `row ${r.rowNumber}` : null,
    r.column ? `column "${r.column.replace(/\d{4,}/g, (m) => 'X'.repeat(m.length))}"` : null, about,
  ].filter(Boolean).join(', ')));
}

/** AI plain-English summaries per issue group (when `ai` is non-null); suggestions only. */
export async function explainImportIssues(db: DbOrTx, ai: AiProvider, actor: Actor, batchId: string): Promise<ImportReport['explanations']> {
  assertCan(actor, 'import.run');
  const b = await loadBatch(db, batchId);
  if (!['CHECKED', 'ACCEPTED', 'COMMITTED'].includes(b.status)) throw new ValidationError('Run the checks first.');
  const groups = await db.select({ code: importIssues.code, severity: importIssues.severity, n: count() }).from(importIssues)
    .where(and(eq(importIssues.batchId, b.id), isNull(importIssues.resolution))).groupBy(importIssues.code, importIssues.severity);
  if (groups.length === 0) return [];
  const order = [...(storedSheets(b).layouts.map((l) => l.sheet)), ...storedSheets(b).unreadable.map((u) => u.sheet)];
  const sheetIndex = (name: string) => order.indexOf(name) + 1;
  const input = [];
  for (const g of groups) {
    const sample = await db.select({ sheet: importIssues.sheet, rowNumber: importIssues.rowNumber, column: importIssues.column }).from(importIssues)
      .where(and(eq(importIssues.batchId, b.id), eq(importIssues.code, g.code))).orderBy(asc(importIssues.rowNumber)).limit(3);
    input.push({ code: g.code, severity: g.severity, count: Number(g.n), examples: issueExamples(g.code as IssueCode, sample, sheetIndex) });
  }
  const res = await ai.explainIssues({ groups: input }, ctxOf(actor, b.id));
  const known = new Set(input.map((g) => g.code));
  const explanations: Explanation[] = res.summaries
    .filter((s) => known.has(s.code))
    .map((s) => ({ code: s.code, summary: String(s.summary).slice(0, 1000), suggestedFix: s.suggestedFix ? String(s.suggestedFix).slice(0, 1000) : null }));
  await db.update(importBatches).set({ explanations }).where(eq(importBatches.id, b.id));
  return explanations;
}

// ------------------------------------------------------------------ report + issues

const uploader = alias(staff, 'uploader');
const accepter = alias(staff, 'accepter');

function summaryOf(r: { b: BatchRow; uploadedByName: string | null; acceptedByName: string | null }): ImportBatchSummary {
  return {
    id: r.b.id, fileName: r.b.fileName, status: r.b.status, uploadedByName: r.uploadedByName ?? '—', uploadedAt: r.b.uploadedAt,
    acceptedByName: r.acceptedByName, committedAt: r.b.committedAt, version: r.b.version,
  };
}

async function batchWithNames(db: DbOrTx, batchId: string) {
  if (!isUuid(batchId)) throw new NotFoundError('This import was not found.');
  const [r] = await db.select({ b: importBatches, uploadedByName: uploader.name, acceptedByName: accepter.name }).from(importBatches)
    .leftJoin(uploader, eq(uploader.id, importBatches.uploadedBy)).leftJoin(accepter, eq(accepter.id, importBatches.acceptedBy))
    .where(eq(importBatches.id, batchId));
  if (!r) throw new NotFoundError('This import was not found.');
  return r;
}

export async function getImportReport(db: DbOrTx, actor: Actor, batchId: string): Promise<ImportReport> {
  assertCan(actor, 'import.run');
  const r = await batchWithNames(db, batchId);
  const counts = await db.select({ severity: importIssues.severity, n: count(), open: sql<number>`count(*) filter (where ${importIssues.resolution} is null)` })
    .from(importIssues).where(eq(importIssues.batchId, batchId)).groupBy(importIssues.severity);
  const issueCounts = Object.fromEntries(IMPORT_ISSUE_SEVERITIES.map((s) => [s, Number(counts.find((c) => c.severity === s)?.n ?? 0)])) as Record<ImportIssueSeverity, number>;
  const totals = storedTotals(r.b);
  return {
    batch: summaryOf(r),
    sheets: (r.b.sheets as StoredSheets | null)?.layouts.map(({ sheet, headerRow, headers, dataRowCount }) => ({ sheet, headerRow, headers, dataRowCount })) ?? [],
    totals: totals ? fromTotalsJson(totals.totals) : null,
    issueCounts,
    unresolvedBlockers: Number(counts.find((c) => c.severity === 'BLOCKER')?.open ?? 0),
    explanations: (r.b.explanations as Explanation[] | null) ?? [],
  };
}

/** Extra facts for the report screen: what the mapping said, rows by kind, sheets left out, the commit check. */
export async function getImportDetails(db: DbOrTx, actor: Actor, batchId: string) {
  assertCan(actor, 'import.run');
  const b = await loadBatch(db, batchId);
  const sheets = b.sheets as StoredSheets | null;
  const totals = storedTotals(b);
  const committed = b.committedTotals as StoredCommitted | null;
  return {
    kind: sheets?.kind ?? null,
    layouts: sheets?.layouts ?? [],
    unreadableSheets: sheets?.unreadable ?? [],
    mapping: storedMapping(b),
    rows: totals?.rows ?? null,
    failure: b.failure,
    acceptedAt: b.acceptedAt,
    checkedAt: b.checkedAt,
    committed: committed
      ? { ...committed, mismatches: committed.mismatches.map((m) => ({ cid: m.cid, sheetPaise: BigInt(m.sheetPaise), dbPaise: BigInt(m.dbPaise) })) }
      : null,
  };
}

export interface SubtotalCheckRow { sheet: string; rowNumber: number; cid: string | null; column: string; sheetPaise: bigint; computedPaise: bigint; ok: boolean }

/** Per-customer subtotal check: sheet subtotal vs the sum of that customer's loan rows, to the paisa. */
export async function listSubtotalChecks(
  db: DbOrTx, actor: Actor, batchId: string, opts: { onlyMismatches?: boolean; page?: number; pageSize?: number } = {},
): Promise<{ rows: SubtotalCheckRow[]; total: number; mismatches: number }> {
  assertCan(actor, 'import.run');
  const b = await loadBatch(db, batchId);
  const all = (storedTotals(b)?.subtotalChecks ?? []).map((c) => ({
    sheet: c.sheet, rowNumber: c.rowNumber, cid: c.cid, column: c.column, sheetPaise: BigInt(c.sheetPaise), computedPaise: BigInt(c.computedPaise),
    ok: c.sheetPaise === c.computedPaise,
  }));
  const filtered = opts.onlyMismatches ? all.filter((c) => !c.ok) : all;
  const pageSize = Math.min(Math.max(opts.pageSize ?? 50, 1), 500);
  const page = Math.max(opts.page ?? 1, 1);
  return { rows: filtered.slice((page - 1) * pageSize, page * pageSize), total: filtered.length, mismatches: all.filter((c) => !c.ok).length };
}

export interface IssueQuery {
  severity?: ImportIssueSeverity;
  code?: string;
  sheet?: string;
  status?: 'open' | 'resolved' | 'all';
  page?: number;
  pageSize?: number;
}

function issueRow(i: typeof importIssues.$inferSelect): ImportIssueRow {
  return {
    id: i.id, severity: i.severity, code: i.code, sheet: i.sheet, rowNumber: i.rowNumber, column: i.column, message: i.message,
    suggestion: i.suggestion, resolution: i.resolution, resolved: i.resolution !== null,
  };
}

/** Issues with every filter the report offers (severity, code, sheet, open/resolved), BLOCKERs first, paged. */
export async function queryImportIssues(db: DbOrTx, actor: Actor, batchId: string, q: IssueQuery = {}): Promise<{ rows: ImportIssueRow[]; total: number }> {
  assertCan(actor, 'import.run');
  if (!isUuid(batchId)) throw new NotFoundError('This import was not found.');
  const where = and(
    eq(importIssues.batchId, batchId),
    q.severity ? eq(importIssues.severity, q.severity) : undefined,
    q.code ? eq(importIssues.code, q.code) : undefined,
    q.sheet ? eq(importIssues.sheet, q.sheet) : undefined,
    q.status === 'open' ? isNull(importIssues.resolution) : q.status === 'resolved' ? isNotNull(importIssues.resolution) : undefined,
  );
  const pageSize = Math.min(Math.max(q.pageSize ?? 50, 1), 500);
  const page = Math.max(q.page ?? 1, 1);
  const [rows, [total]] = await Promise.all([
    db.select().from(importIssues).where(where)
      .orderBy(asc(importIssues.severity), sql`${importIssues.sheet} asc nulls first`, sql`${importIssues.rowNumber} asc nulls first`, asc(importIssues.code), asc(importIssues.id))
      .limit(pageSize).offset((page - 1) * pageSize),
    db.select({ n: count() }).from(importIssues).where(where),
  ]);
  return { rows: rows.map(issueRow), total: Number(total?.n ?? 0) };
}

export async function listImportIssues(
  db: DbOrTx, actor: Actor, batchId: string, opts?: { severity?: ImportIssueRow['severity']; page?: number; pageSize?: number },
): Promise<{ rows: ImportIssueRow[]; total: number }> {
  return queryImportIssues(db, actor, batchId, { severity: opts?.severity, page: opts?.page, pageSize: opts?.pageSize, status: 'all' });
}

/** Codes (with counts) and sheets present in a batch's issues, for the report filters. */
export async function getIssueFacets(db: DbOrTx, actor: Actor, batchId: string) {
  assertCan(actor, 'import.run');
  if (!isUuid(batchId)) throw new NotFoundError('This import was not found.');
  const rows = await db.select({
    code: importIssues.code, severity: importIssues.severity, sheet: importIssues.sheet, n: count(),
    open: sql<number>`count(*) filter (where ${importIssues.resolution} is null)`,
  }).from(importIssues).where(eq(importIssues.batchId, batchId)).groupBy(importIssues.code, importIssues.severity, importIssues.sheet);
  const codes = new Map<string, { code: string; severity: ImportIssueSeverity; total: number; open: number; canAccept: boolean; canExclude: boolean }>();
  for (const r of rows) {
    const info = ISSUE_CODES[r.code as IssueCode];
    const c = codes.get(r.code) ?? { code: r.code, severity: r.severity, total: 0, open: 0, canAccept: (info?.canAccept ?? false) && !(info as IssueCodeInfo | undefined)?.perRowOnly, canExclude: info?.canExclude ?? false };
    c.total += Number(r.n);
    c.open += Number(r.open);
    codes.set(r.code, c);
  }
  const order = { BLOCKER: 0, WARNING: 1, INFO: 2 } as const;
  return {
    codes: [...codes.values()].sort((a, b) => order[a.severity] - order[b.severity] || a.code.localeCompare(b.code)),
    sheets: [...new Set(rows.map((r) => r.sheet).filter((s): s is string => !!s))].sort(),
  };
}

// ------------------------------------------------------------------ resolutions

/** Minor 2: an Aadhaar or PAN typed into a decision's reason is never stored. */
const reason = z.string().trim().min(3, 'Write a short reason (at least 3 characters).').max(500, 'Keep the reason under 500 characters.').transform(scrubText);
const resolutionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('ACCEPT'), reason }),
  z.object({ action: z.literal('EXCLUDE'), reason }),
  z.object({ action: z.literal('MAP_ALIAS'), staffId: z.string().refine(isUuid, 'Choose a staff member'), reason: z.string().trim().max(500).transform(scrubText).optional() }),
  z.object({ action: z.literal('REOPEN') }),
]);

function resolutionAllowed(code: string, severity: ImportIssueSeverity, suggestion: IssueSuggestion | null, r: IssueResolution): boolean {
  const s = suggestion ?? ({} as IssueSuggestion);
  switch (r.action) {
    case 'ACCEPT': return severity !== 'BLOCKER' || s.canAccept === true;
    case 'EXCLUDE': return s.canExclude === true;
    case 'MAP_ALIAS': return code === 'UNKNOWN_STAFF';
  }
}

const notAllowedMessage = (action: IssueResolution['action']) => ({
  ACCEPT: 'This issue blocks the import and cannot just be accepted. Fix the sheet and upload it again, or leave the row out.',
  EXCLUDE: 'This issue is not about one row or customer, so nothing can be left out for it. Fix the mapping or the sheet.',
  MAP_ALIAS: 'Only an unknown staff name can be linked to a staff member.',
})[action];

/** A person resolves an issue (e.g. map an unknown staff name to an alias, or ignore a row). */
export async function resolveImportIssue(db: DbOrTx, actor: Actor, issueId: string, resolution: unknown): Promise<void> {
  assertCan(actor, 'import.run');
  const r = parseInput(resolutionSchema, resolution);
  if (!isUuid(issueId)) throw new NotFoundError('This issue was not found.');
  await db.transaction(async (tx) => {
    const [issue] = await tx.select().from(importIssues).where(eq(importIssues.id, issueId));
    if (!issue) throw new NotFoundError('This issue was not found.');
    const b = await loadBatch(tx, issue.batchId, { lock: true });
    if (b.status !== 'CHECKED') throw statusError(b, 'change decisions on issues');
    let stored: Record<string, unknown> | null = null;
    if (r.action !== 'REOPEN') {
      if (!resolutionAllowed(issue.code, issue.severity, issue.suggestion as IssueSuggestion, r as IssueResolution)) throw new ValidationError(notAllowedMessage(r.action));
      stored = { ...r };
      if (r.action === 'MAP_ALIAS') {
        const [s] = await tx.select({ id: staff.id, name: staff.name }).from(staff).where(eq(staff.id, r.staffId));
        if (!s) throw new ValidationError('Choose a staff member.', { staffId: 'Unknown staff member' });
        stored = { action: 'MAP_ALIAS', staffId: s.id, staffName: s.name, reason: r.reason ?? null };
      }
    }
    await tx.update(importIssues).set({ resolution: stored, resolvedBy: stored ? actor.staffId : null, resolvedAt: stored ? new Date() : null })
      .where(eq(importIssues.id, issue.id));
    await tx.update(importBatches).set({ version: b.version + 1 }).where(eq(importBatches.id, b.id));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'import.issueResolved', entityType: 'import_issue', entityId: issue.id, ip: actor.ip,
      after: { batchId: b.id, code: issue.code, sheet: issue.sheet, rowNumber: issue.rowNumber, action: r.action, staffId: r.action === 'MAP_ALIAS' ? r.staffId : null },
      reason: 'reason' in r ? r.reason ?? null : null,
    });
  });
}

const groupSchema = z.object({
  batchId: z.string().refine(isUuid, 'Unknown import'),
  code: z.string().min(1).max(60),
  action: z.enum(['ACCEPT', 'EXCLUDE']),
  reason,
});

/** One decision for every open issue of a code (e.g. accept all "pending interest empty" notes). Returns how many changed. */
export async function resolveImportIssueGroup(db: DbOrTx, actor: Actor, input: unknown): Promise<number> {
  assertCan(actor, 'import.run');
  const v = parseInput(groupSchema, input);
  const info: IssueCodeInfo | undefined = ISSUE_CODES[v.code as IssueCode];
  if (!info) throw new ValidationError('Unknown issue type.');
  if (info.perRowOnly) throw new ValidationError('Each of these must be confirmed row by row.');
  if (!resolutionAllowed(v.code, info.severity, { ...info, scope: info.scope } as IssueSuggestion, { action: v.action, reason: v.reason })) {
    throw new ValidationError(notAllowedMessage(v.action));
  }
  return db.transaction(async (tx) => {
    const b = await loadBatch(tx, v.batchId, { lock: true });
    if (b.status !== 'CHECKED') throw statusError(b, 'change decisions on issues');
    const changed = await tx.update(importIssues)
      .set({ resolution: { action: v.action, reason: v.reason }, resolvedBy: actor.staffId, resolvedAt: new Date() })
      .where(and(
        eq(importIssues.batchId, b.id), eq(importIssues.code, v.code), isNull(importIssues.resolution),
        // Per-issue limits win over the code's default (e.g. an inferred subtotal that may be a loan cannot be accepted).
        v.action === 'ACCEPT' && info.severity === 'BLOCKER' ? sql`(${importIssues.suggestion}->>'canAccept')::boolean = true` : undefined,
        v.action === 'EXCLUDE' ? sql`(${importIssues.suggestion}->>'canExclude')::boolean = true` : undefined,
      ))
      .returning({ id: importIssues.id });
    await tx.update(importBatches).set({ version: b.version + 1 }).where(eq(importBatches.id, b.id));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'import.issueResolved', entityType: ENTITY, entityId: b.id, ip: actor.ip,
      after: { code: v.code, action: v.action, count: changed.length }, reason: v.reason,
    });
    return changed.length;
  });
}

// ------------------------------------------------------------------ accept + commit

async function openBlockers(db: DbOrTx, batchId: string): Promise<number> {
  const [r] = await db.select({ n: count() }).from(importIssues)
    .where(and(eq(importIssues.batchId, batchId), eq(importIssues.severity, 'BLOCKER'), isNull(importIssues.resolution)));
  return Number(r?.n ?? 0);
}

/** import.commit (MD): no unresolved BLOCKERs -> ACCEPTED. */
export async function acceptImport(db: DbOrTx, actor: Actor, batchId: string, expectedVersion: number): Promise<void> {
  assertCan(actor, 'import.commit');
  await db.transaction(async (tx) => {
    const b = await loadBatch(tx, batchId, { lock: true });
    if (b.status !== 'CHECKED') throw b.status === 'ACCEPTED' || b.status === 'COMMITTED' ? statusError(b, 'accept it again') : new ValidationError('Run the checks first.');
    if (b.version !== expectedVersion) throw new StaleEditError();
    const blockers = await openBlockers(tx, b.id);
    if (blockers > 0) throw new ValidationError(`${blockers} blocking issue${blockers === 1 ? '' : 's'} still need${blockers === 1 ? 's' : ''} a decision before the import can be accepted.`);
    const totals = storedTotals(b);
    if (!totals || totals.totals.loans === 0) throw new ValidationError('There are no loan rows to import.');
    await tx.update(importBatches).set({ status: 'ACCEPTED', acceptedBy: actor.staffId, acceptedAt: new Date(), version: b.version + 1 })
      .where(eq(importBatches.id, b.id));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'import.accepted', entityType: ENTITY, entityId: b.id, ip: actor.ip,
      after: { customers: totals.totals.customers, loans: totals.totals.loans },
    });
  });
}

class DryRunRollback extends Error {
  constructor(readonly result: CommitResult) {
    super('dry run');
  }
}

export interface AliasConflict { alias: string; existingStaffName: string; chosenStaffName: string }
interface Applied { result: CommitResult; customerIds: string[]; byType: Record<string, { loans: number; pendingPaise: bigint }>; aliasConflicts: AliasConflict[] }

/** Writes the plan inside `tx`. Verifies, inside the same transaction, that what the database now holds equals the plan. */
async function applyCommit(tx: Tx, actor: Actor, b: BatchRow): Promise<Applied> {
  const rows = await tx.select({ id: importRows.id, sheet: importRows.sheet, rowNumber: importRows.rowNumber, normalised: importRows.normalised })
    .from(importRows).where(and(eq(importRows.batchId, b.id), eq(importRows.kind, 'DATA')));
  if (rows.some((r) => r.normalised === null)) throw new ConflictError(PURGED_MESSAGE);
  const issues = await tx.select({
    code: importIssues.code, sheet: importIssues.sheet, rowNumber: importIssues.rowNumber, suggestion: importIssues.suggestion, resolution: importIssues.resolution,
  }).from(importIssues).where(and(eq(importIssues.batchId, b.id), isNotNull(importIssues.resolution)));
  const ctx = await checkContext(tx, b.id);
  const staffByNorm = new Map<string, string>();
  for (const s of ctx.staff) staffByNorm.set(normaliseName(s.name), s.id);
  for (const a of ctx.aliases) staffByNorm.set(a.aliasNormalised, a.staffId);
  const plan = buildCommitPlan({
    rows: rows.map((r) => ({ id: r.id, sheet: r.sheet, rowNumber: r.rowNumber, normalised: r.normalised as NormalisedLoan })),
    issues: issues.map((i) => ({ ...i, suggestion: i.suggestion as IssueSuggestion, resolution: i.resolution as IssueResolution })),
    staffByNorm,
    maxPhones: ctx.maxPhones,
  });
  if (plan.customers.length === 0) throw new ValidationError('Every row was left out; there is nothing to import.');

  // Lock order: take the CID counter row FIRST (ensureCidCounterAbove holds it until this transaction ends), then
  // re-read which CIDs exist. A registration (nextCid) waits for this commit and then continues above the highest
  // imported CID, so no CID can be handed out twice. A commit therefore pauses new registrations while it runs.
  const maxCid = plan.customers.reduce((m, c) => Math.max(m, parseCid(c.cid) ?? 0), 0);
  if (maxCid > 0) await ensureCidCounterAbove(tx, `CID${String(maxCid).padStart(4, '0')}`);
  const plannedCids = plan.customers.map((c) => c.cid);
  const taken = new Set<string>();
  for (const part of chunks(plannedCids, 1000)) {
    for (const r of await tx.select({ cid: customers.cid }).from(customers).where(inArray(customers.cid, part))) taken.add(r.cid);
  }
  const clash = plan.customers.find((c) => taken.has(c.cid));
  if (clash) throw new ConflictError(`${clash.cid} was registered after the checks ran. Run the checks again.`);
  const loanClash = plan.customers.flatMap((c) => c.loans).find((l) => ctx.existingLoanKeys.has(loanKey(l.concernCode, l.subHead)));
  if (loanClash) throw new ConflictError(`Loan ${loanClash.subHead} was added after the checks ran. Run the checks again.`);

  // I2 + m5: an Aadhaar or PAN registered since the checks ran is never imported as a silent second record.
  // Registrations wait for the counter lock held above; edits and document confirmations hold the identity-vault lock
  // (shared) while they check and save a number, so this commit takes it exclusively first (lock order: counter →
  // identity vault → audit chain; see lockIdentityVault): it waits for those already saving, and later ones see what it
  // imports. A match is allowed only for the exact customer a person accepted as a different person for that kind of
  // number; any other match fails the commit, and the re-run checks ask for a decision.
  const identity = new Map(plan.customers.map((c) => {
    const values: { kind: 'AADHAAR' | 'PAN'; value: string; hash: string }[] = [];
    for (const [kind, cell, field] of [['AADHAAR', c.aadhaar, 'aadhaar'], ['PAN', c.pan, 'pan']] as const) {
      if (!cell) continue;
      const value = decryptSecret(cell.enc, importCellAad(b.id, cell.rowIndex, field));
      values.push({ kind, value, hash: lookupHash(kind, value) });
    }
    return [c.cid, values] as const;
  }));
  await lockIdentityVault(tx, 'COMMIT_CHECK');
  const owners = new Map<string, Set<string>>();
  for (const part of chunks([...identity.values()].flat().map((v) => v.hash), 1000)) {
    const found = await tx.select({ hash: kycSecrets.lookupHash, cid: customers.cid }).from(kycSecrets)
      .innerJoin(customers, eq(customers.id, kycSecrets.customerId))
      .where(and(inArray(kycSecrets.lookupHash, part), isNull(kycSecrets.supersededAt)));
    for (const r of found) owners.set(r.hash, (owners.get(r.hash) ?? new Set()).add(r.cid));
  }
  for (const c of plan.customers) {
    for (const v of identity.get(c.cid)!) {
      const other = [...owners.get(v.hash) ?? []].find((cid) => !c.acceptedOwners[v.kind].includes(cid));
      if (other) {
        throw new ConflictError(`The ${v.kind === 'AADHAAR' ? 'Aadhaar' : 'PAN'} of ${c.cid} was registered for ${other} after the checks ran. Run the checks again and decide that customer.`);
      }
    }
  }

  // m6: two CIDs of this import with the same Aadhaar / PAN (DUPLICATE_AADHAAR / DUPLICATE_PAN, neither left out) are
  // never imported silently: both are marked "possible duplicate" (DUPLICATE_OVERRIDDEN, the MD accepted the import
  // with that warning) with the other CIDs, and the timeline says so.
  const byHash = new Map<string, { kind: 'AADHAAR' | 'PAN'; cids: string[] }>();
  for (const [cid, values] of identity) {
    for (const v of values) byHash.set(v.hash, { kind: v.kind, cids: [...byHash.get(v.hash)?.cids ?? [], cid] });
  }
  const sheetTwins = new Map<string, { candidateCids: string[]; reason: string }>();
  for (const { kind, cids } of byHash.values()) {
    if (cids.length < 2) continue;
    for (const cid of cids) {
      const others = [...new Set([...(sheetTwins.get(cid)?.candidateCids ?? []), ...cids.filter((x) => x !== cid)])].sort();
      const label = kind === 'AADHAAR' ? 'Aadhaar' : 'PAN';
      const reason = sheetTwins.has(cid) ? `Same Aadhaar or PAN as ${others.join(', ')} in the imported sheet` : `Same ${label} as ${others.join(', ')} in the imported sheet`;
      sheetTwins.set(cid, { candidateCids: others, reason });
    }
  }
  const overrideReason = (c: PlannedCustomer) => c.duplicateOverrideReason ?? sheetTwins.get(c.cid)?.reason ?? null;

  const [concernRows, branchRows] = await Promise.all([
    tx.select({ id: concerns.id, code: concerns.code }).from(concerns),
    tx.select({ id: branches.id, code: branches.code }).from(branches),
  ]);
  const concernId = new Map(concernRows.map((c) => [c.code, c.id]));
  const branchId = new Map(branchRows.map((c) => [c.code, c.id]));
  const options = storedMapping(b)?.options;
  const defaultBranch = options?.defaultBranchCode ? branchId.get(options.defaultBranchCode) : undefined;
  const preferredLanguage = await getSetting(tx, 'customers.defaultLanguage');

  // Minor 8: a customer whose rows give no known branch goes to the branch chosen at mapping, never the importer's own.
  const branchOf = (c: PlannedCustomer): string => {
    const id = (c.branchCode && branchId.get(c.branchCode)) || defaultBranch;
    if (!id) throw new ValidationError(`${c.cid} has no branch in the sheet. Choose the branch for such customers on the mapping step, then run the checks again.`);
    return id;
  };

  // Customers
  const idByCid = new Map<string, string>();
  for (const part of chunks(plan.customers, 500)) {
    const inserted = await tx.insert(customers).values(part.map((c: PlannedCustomer) => ({
      cid: c.cid, legacySno: c.legacySno, branchId: branchOf(c), fullName: c.fullName,
      nameNormalised: normaliseName(c.fullName), nickname: c.nickname, aadhaarName: c.aadhaarName, dob: c.dob, address: c.address,
      aadhaarLast4: c.aadhaarLast4,
      // A sheet is not a verified Aadhaar QR: same rule as registration (AADHAAR_UNVERIFIED until a QR is verified).
      riskFlags: ['IMPORTED_UNCHECKED', 'AADHAAR_UNVERIFIED', ...(overrideReason(c) ? ['DUPLICATE_OVERRIDDEN'] : [])],
      duplicateOverrideReason: overrideReason(c) ? scrubText(overrideReason(c)!) : null,
      preferredLanguage,
      aadhaarQrStatus: 'NOT_SCANNED' as const, source: 'IMPORT' as const, importBatchId: b.id, createdBy: actor.staffId,
    }))).returning({ id: customers.id, cid: customers.cid });
    for (const r of inserted) idByCid.set(r.cid, r.id);
  }
  // Phones
  const phoneRows = plan.customers.flatMap((c) => c.phones.map((phone, i) => ({
    customerId: idByCid.get(c.cid)!, phone, phoneHash: lookupHash('PHONE', phone), isPrimary: i === 0, createdBy: actor.staffId,
  })));
  for (const part of chunks(phoneRows, 1000)) await tx.insert(customerPhones).values(part);

  // Vault (new customers have no current secret, so nothing is superseded)
  const secretRows = plan.customers.flatMap((c) => {
    const customerId = idByCid.get(c.cid)!;
    return identity.get(c.cid)!.map((v): typeof kycSecrets.$inferInsert => ({
      customerId, kind: v.kind, ciphertext: encryptSecret(v.value, vaultAad(customerId, v.kind)), last4: v.value.slice(-4), lookupHash: v.hash,
      createdBy: actor.staffId,
    }));
  });
  for (const part of chunks(secretRows, 500)) await tx.insert(kycSecrets).values(part);

  // Staff aliases chosen on the report. A spelling already linked to a different staff member is not overwritten:
  // it is reported (the loans keep the person's choice).
  let aliasesCreated = 0;
  const aliasConflicts: AliasConflict[] = [];
  for (const a of plan.aliases) {
    const r = await tx.insert(staffAliases).values({ alias: a.alias, aliasNormalised: a.aliasNormalised, staffId: a.staffId, importBatchId: b.id, createdBy: actor.staffId })
      .onConflictDoNothing().returning({ id: staffAliases.id });
    aliasesCreated += r.length;
    if (r.length === 0) {
      const [existing] = await tx.select({ staffId: staffAliases.staffId, name: staff.name }).from(staffAliases)
        .innerJoin(staff, eq(staff.id, staffAliases.staffId)).where(eq(staffAliases.aliasNormalised, a.aliasNormalised));
      if (existing && existing.staffId !== a.staffId) {
        const [chosen] = await tx.select({ name: staff.name }).from(staff).where(eq(staff.id, a.staffId));
        aliasConflicts.push({ alias: a.alias, existingStaffName: existing.name, chosenStaffName: chosen?.name ?? '' });
      }
    }
  }

  // Loans + opening balances
  const allLoans = plan.customers.flatMap((c) => c.loans);
  const loanIdByRow = new Map<string, string>();
  for (const part of chunks(allLoans, 500)) {
    const inserted = await tx.insert(loans).values(part.map((l) => ({
      customerId: idByCid.get(l.cid)!, concernId: concernId.get(l.concernCode)!, type: l.type, subHead: l.subHead, legacySno: l.legacySno,
      status: 'OPEN' as const, principalPaise: l.principalPaise, roiBpsPerMonth: l.roiBps, loanDate: l.loanDate, billDate: l.billDate,
      vehicleNo: l.vehicleNo, vehicleName: l.vehicleName, followByStaffId: l.followByStaffId, supportStaffId: l.supportStaffId,
      source: 'IMPORT' as const, legacyTerms: l.legacyTerms, importBatchId: b.id, createdBy: actor.staffId,
    }))).returning({ id: loans.id, concernId: loans.concernId, subHead: loans.subHead });
    const back = new Map(inserted.map((r) => [`${r.concernId}|${r.subHead}`, r.id]));
    for (const l of part) loanIdByRow.set(l.rowId, back.get(`${concernId.get(l.concernCode)}|${l.subHead}`)!);
  }
  for (const part of chunks(allLoans, 500)) {
    await tx.insert(loanEvents).values(part.map((l) => ({
      loanId: loanIdByRow.get(l.rowId)!, seq: 1, kind: 'OPENING_BALANCE' as const, eventDate: l.asOfDate,
      principalPaise: l.pendingPrincipalPaise, interestPaise: l.pendingInterestPaise,
      payload: openingBalancePayloadSchema.parse({ monthsDue: l.monthsDue, lastPaidDate: l.lastPaidDate, lastPaidPaise: l.lastPaidPaise?.toString() ?? null }),
      importBatchId: b.id, createdBy: actor.staffId,
    })));
  }
  for (const part of chunks(plan.customers, 1000)) {
    await tx.insert(customerEvents).values(part.map((c) => ({
      customerId: idByCid.get(c.cid)!, kind: 'IMPORTED' as const, actorStaffId: actor.staffId, entityType: ENTITY, entityId: b.id,
      summary: { batchId: b.id, fileName: b.fileName, loans: c.loans.length, sheet: c.firstSheet, row: c.firstRow },
    })));
  }
  const twinEvents = plan.customers.filter((c) => sheetTwins.has(c.cid)).map((c) => ({
    customerId: idByCid.get(c.cid)!, kind: 'DEDUPE_OVERRIDDEN' as const, actorStaffId: actor.staffId, entityType: ENTITY, entityId: b.id,
    summary: { candidateCids: sheetTwins.get(c.cid)!.candidateCids, reason: sheetTwins.get(c.cid)!.reason, importBatchId: b.id },
  }));
  for (const part of chunks(twinEvents, 1000)) await tx.insert(customerEvents).values(part);

  // Inside the transaction: what the database holds now must equal what was planned, to the paisa.
  const planned = new Map(plan.customers.map((c) => [c.cid, c.loans.reduce((a, l) => a + l.pendingPrincipalPaise + l.pendingInterestPaise, 0n)]));
  const db = await dbTotals(tx, b.id);
  for (const [cid, paise] of planned) {
    if ((db.get(cid) ?? -1n) !== paise) throw new Error(`commit verification failed for ${cid}`);
  }
  const byType: Applied['byType'] = {};
  for (const l of allLoans) {
    const t = (byType[l.type] ??= { loans: 0, pendingPaise: 0n });
    t.loans++;
    t.pendingPaise += l.pendingPrincipalPaise + l.pendingInterestPaise;
  }
  return {
    result: { customersCreated: plan.customers.length, loansCreated: allLoans.length, aliasesCreated, mismatches: [] },
    customerIds: [...idByCid.values()],
    byType,
    aliasConflicts,
  };
}

/** Per-customer pending principal + interest of this batch's loans, recomputed from the opening-balance events. */
async function dbTotals(db: DbOrTx, batchId: string): Promise<Map<string, bigint>> {
  const rows = await db.select({ cid: customers.cid, paise: sql<string>`sum(${loanEvents.principalPaise} + ${loanEvents.interestPaise})` })
    .from(loanEvents).innerJoin(loans, eq(loans.id, loanEvents.loanId)).innerJoin(customers, eq(customers.id, loans.customerId))
    .where(and(eq(loans.importBatchId, batchId), eq(loanEvents.kind, 'OPENING_BALANCE'))).groupBy(customers.cid);
  return new Map(rows.map((r) => [r.cid, BigInt(r.paise)]));
}

/** Sheet totals vs the database, per committed customer. Differences exist only where a person left rows out or accepted a subtotal difference. */
function compareWithSheet(b: BatchRow, db: Map<string, bigint>): CommitResult['mismatches'] {
  const sheet = storedTotals(b)?.totals.perCustomerPaise ?? {};
  const out: CommitResult['mismatches'] = [];
  for (const [cid, dbPaise] of db) {
    const s = sheet[cid];
    const sheetPaise = s === undefined ? 0n : BigInt(s);
    if (sheetPaise !== dbPaise) out.push({ cid, sheetPaise, dbPaise });
  }
  return out.sort((a, c) => a.cid.localeCompare(c.cid));
}

/**
 * import.commit (MD), ACCEPTED only, one transaction: customers (+phones, vault, ensureCidCounterAbove), loans,
 * OPENING_BALANCE loan_events, staff_aliases, customer_events IMPORTED, the post-commit check (per-customer totals
 * recomputed from the database vs the sheet, written to committed_totals), audit 'import.committed' with batch totals.
 * Only the My-actions alert for differences is raised after the transaction. A committed batch cannot be committed again.
 * Locks: the batch row and the CID counter row are held until the transaction ends, so new registrations wait while
 * a commit runs.
 */
export async function commitImport(db: DbOrTx, actor: Actor, batchId: string): Promise<CommitResult> {
  assertCan(actor, 'import.commit');
  let outcome: { applied: Applied; mismatches: CommitResult['mismatches'] };
  try {
    outcome = await db.transaction(async (tx) => {
      const b = await loadBatch(tx, batchId, { lock: true });
      if (b.status === 'COMMITTED') throw new ConflictError('This import is already committed. A file can be committed only once.');
      if (b.status !== 'ACCEPTED') throw new ValidationError('An MD must accept the import report before it is committed.');
      if ((await openBlockers(tx, b.id)) > 0) throw new ValidationError('There are blocking issues without a decision. Run the checks again.');
      const a = await applyCommit(tx, actor, b).catch((e: unknown) => {
        if (isUniqueViolation(e)) throw new ConflictError('Something in this import was saved by someone else meanwhile. Run the checks again.');
        throw e;
      });
      // Post-commit check, inside the same transaction: what the database now holds per customer vs the sheet.
      const dbt = await dbTotals(tx, b.id);
      const mismatches = compareWithSheet(b, dbt);
      const committed: StoredCommitted = {
        customersCreated: a.result.customersCreated, loansCreated: a.result.loansCreated, aliasesCreated: a.result.aliasesCreated,
        aliasConflicts: a.aliasConflicts, perCustomerPaise: Object.fromEntries([...dbt].map(([k, v]) => [k, v.toString()])),
        mismatches: mismatches.map((m) => ({ cid: m.cid, sheetPaise: m.sheetPaise.toString(), dbPaise: m.dbPaise.toString() })),
        checkedAt: new Date().toISOString(),
      };
      await tx.update(importBatches).set({
        status: 'COMMITTED', committedAt: new Date(), committedBy: actor.staffId, committedTotals: committed, version: b.version + 1, failure: null,
      }).where(eq(importBatches.id, b.id));
      const totals = storedTotals(b)!;
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'import.committed', entityType: ENTITY, entityId: b.id, ip: actor.ip,
        after: {
          fileName: b.fileName, customersCreated: a.result.customersCreated, loansCreated: a.result.loansCreated, aliasesCreated: a.result.aliasesCreated,
          sheetTotals: totals.totals.byType, committedByType: Object.fromEntries(Object.entries(a.byType).map(([k, v]) => [k, { loans: v.loans, pendingPaise: v.pendingPaise.toString() }])),
          cidCounter: CID_COUNTER, postCommitDifferences: mismatches.length, aliasConflicts: a.aliasConflicts.length,
          firstDifferences: mismatches.slice(0, 20).map((m) => ({ cid: m.cid, sheetPaise: m.sheetPaise, dbPaise: m.dbPaise })),
        },
      });
      return { applied: a, mismatches };
    });
  } catch (e) {
    if (!(e instanceof ConflictError && /already committed/.test(e.message)) && !(e instanceof ValidationError)) {
      // Nothing was written (the transaction rolled back); say so on the batch so the person re-runs the checks.
      const message = e instanceof ConflictError ? e.message : 'The commit failed and nothing was saved. Run the checks again, then accept and commit.';
      await db.update(importBatches).set({ status: 'FAILED', failure: message }).where(and(eq(importBatches.id, batchId), eq(importBatches.status, 'ACCEPTED')));
    }
    throw e;
  }
  const { applied, mismatches } = outcome;
  if (mismatches.length > 0 || applied.aliasConflicts.length > 0) {
    try {
      await createActionItem(db, {
        kind: 'import.postCommitDifferences', assigneeRole: 'MD', entityType: ENTITY, entityId: batchId, href: `/admin/import/${batchId}`,
        params: { customers: mismatches.length, aliases: applied.aliasConflicts.length }, dedupeKey: `import.postCommit:${batchId}`,
      });
    } catch (e) {
      // The commit and its check are saved; a missing alert must not turn a successful commit into an error.
      console.error('[import] could not raise the post-commit alert', { name: (e as Error)?.name, code: pgCode(e) ?? null });
    }
  }
  return { ...applied.result, mismatches };
}

/**
 * Dry run (import.run): does the whole commit in a transaction and rolls it back — counts and the per-customer check
 * without saving anything. Works on CHECKED or ACCEPTED batches with no blocking issue left. Like a commit, it holds
 * the CID counter row (and the batch row) until it rolls back, so new registrations wait while it runs.
 */
export async function dryRunImport(db: DbOrTx, actor: Actor, batchId: string): Promise<CommitResult> {
  assertCan(actor, 'import.run');
  try {
    await db.transaction(async (tx) => {
      // NOWAIT: a dry run never queues behind (or races) a commit of the same batch — it says so plainly instead.
      const b = await loadBatch(tx, batchId, { lock: true, noWait: true });
      if (b.status !== 'CHECKED' && b.status !== 'ACCEPTED') throw b.status === 'COMMITTED' ? statusError(b, 'try it again') : new ValidationError('Run the checks first.');
      if ((await openBlockers(tx, b.id)) > 0) throw new ValidationError('Decide every blocking issue first; the dry run imports exactly what a commit would.');
      const a = await applyCommit(tx, actor, b);
      throw new DryRunRollback({ ...a.result, mismatches: compareWithSheet(b, await dbTotals(tx, b.id)) });
    });
  } catch (e) {
    if (e instanceof DryRunRollback) return e.result;
    throw e;
  }
  throw new Error('unreachable');
}

export async function listImportBatches(db: DbOrTx, actor: Actor): Promise<ImportBatchSummary[]> {
  assertCan(actor, 'import.run');
  const rows = await db.select({ b: importBatches, uploadedByName: uploader.name, acceptedByName: accepter.name }).from(importBatches)
    .leftJoin(uploader, eq(uploader.id, importBatches.uploadedBy)).leftJoin(accepter, eq(accepter.id, importBatches.acceptedBy))
    .orderBy(desc(importBatches.uploadedAt)).limit(200);
  return rows.map(summaryOf);
}

/** Active staff for the "this name means…" picker on unknown-staff issues. */
export async function listStaffForAliases(db: DbOrTx, actor: Actor): Promise<{ id: string; name: string }[]> {
  assertCan(actor, 'import.run');
  return db.select({ id: staff.id, name: staff.name }).from(staff).where(eq(staff.active, true)).orderBy(asc(staff.name));
}

/** The report as an .xlsx (counts, totals, every issue with sheet/row/column). */
export async function exportImportReportXlsx(db: DbOrTx, actor: Actor, batchId: string): Promise<Uint8Array> {
  const report = await getImportReport(db, actor, batchId);
  const issues = await db.select().from(importIssues).where(eq(importIssues.batchId, batchId))
    .orderBy(asc(importIssues.severity), sql`${importIssues.sheet} asc nulls first`, sql`${importIssues.rowNumber} asc nulls first`, asc(importIssues.code));
  const checks = await listSubtotalChecks(db, actor, batchId, { pageSize: 500, page: 1 });
  const allChecks: SubtotalCheckRow[] = [...checks.rows];
  for (let page = 2; allChecks.length < checks.total; page++) allChecks.push(...(await listSubtotalChecks(db, actor, batchId, { pageSize: 500, page })).rows);
  return buildReportWorkbook({ report, issues: issues.map(issueRow), checks: allChecks });
}


function maskedSamplesFromScan(scan: WorkbookScan): Record<string, Record<string, string[]>> {
  return Object.fromEntries(Object.entries(scan.samples).map(([sheet, cols]) => [sheet, maskSamples(cols, 5)]));
}

/** A few masked values per column (names -> initials, digits of numbers -> X), stored at upload — no file read. */
export async function getMappingSamples(db: DbOrTx, s3: S3Client, actor: Actor, batchId: string): Promise<Record<string, Record<string, string[]>>> {
  assertCan(actor, 'import.run');
  const b = await loadBatch(db, batchId);
  const stored = storedSheets(b);
  if (stored.samples) return Object.fromEntries(Object.entries(stored.samples).map(([sheet, cols]) => [sheet, Object.fromEntries(Object.entries(cols).map(([h, v]) => [h, v.slice(0, 3)]))]));
  try {
    return maskedSamplesFromScan(scanWorkbook(await fileBytes(s3, b), stored.kind, { samples: 6 }));
  } catch (e) {
    return unreadable(e);
  }
}

/** Branches and concerns a person can choose as defaults on the mapping step. */
export async function getImportChoices(db: DbOrTx, actor: Actor): Promise<{ branches: { code: string; name: string }[]; concerns: { code: string; name: string }[] }> {
  assertCan(actor, 'import.run');
  const [b, c] = await Promise.all([
    db.select({ code: branches.code, name: branches.name }).from(branches).where(eq(branches.active, true)).orderBy(asc(branches.code)),
    db.select({ code: concerns.code, name: concerns.name }).from(concerns).where(eq(concerns.active, true)).orderBy(asc(concerns.code)),
  ]);
  return { branches: b, concerns: c };
}

/** What a purged import row's raw copy is replaced with. */
const PURGED_ROW = { purged: true } as const;

/**
 * Minor 9 + m7 (worker, nightly): personal data an import keeps outside the customer records is deleted after the MD
 * setting imports.rowDataRetentionDays — for a committed batch counted from the commit, for one never committed
 * (abandoned at any step, or failed) from its upload:
 * - the row copies (raw cells and normalised values: names, phones, addresses, dates of birth) are emptied;
 * - the sealed copy of the uploaded file in S3 (the whole sheet) is deleted — first, so a failed delete is retried the
 *   next night before anything is marked done.
 * Issues (with their decisions), totals and each row's sheet / row number stay, so the report remains readable.
 * Exactly one audit row per batch ('import.rowsPurged': rows, retention, file deleted, committed or not), which also
 * marks the batch as done. A cleared batch that was never committed can no longer be checked or committed (plain message).
 */
export async function purgeOldImportData(db: DbOrTx, s3: S3Client, now = new Date()): Promise<{ batches: number; rows: number }> {
  const days = await getSetting(db, 'imports.rowDataRetentionDays');
  const before = new Date(now.getTime() - days * 86_400_000);
  const done = sql`exists (select 1 from audit_log a where a.action = 'import.rowsPurged' and a.entity_type = ${ENTITY} and a.entity_id = ${importBatches.id}::text)`;
  const due = await db.select({ id: importBatches.id, s3Key: importBatches.s3Key, status: importBatches.status }).from(importBatches)
    .where(and(
      sql`((${importBatches.status} = 'COMMITTED' and ${importBatches.committedAt} < ${before})
        or (${importBatches.status} <> 'COMMITTED' and ${importBatches.uploadedAt} < ${before}))`,
      sql`not ${done}`,
    ));
  let batches = 0;
  let rows = 0;
  for (const b of due) {
    await deleteObjects(s3, filesBucket(), [b.s3Key]);
    rows += await db.transaction(async (tx) => {
      const r = await tx.update(importRows).set({ raw: PURGED_ROW, normalised: null })
        .where(and(eq(importRows.batchId, b.id), sql`${importRows.raw} <> ${JSON.stringify(PURGED_ROW)}::jsonb`))
        .returning({ id: importRows.id });
      await recordAudit(tx, {
        actorStaffId: null, action: 'import.rowsPurged', entityType: ENTITY, entityId: b.id,
        after: { rows: r.length, retentionDays: days, fileDeleted: true, committed: b.status === 'COMMITTED' },
      });
      return r.length;
    });
    batches += 1;
  }
  return { batches, rows };
}
