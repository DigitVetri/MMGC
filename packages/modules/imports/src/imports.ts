// Owner: T5 (Importer).
import type { S3Client } from '@aws-sdk/client-s3';
import type { AiProvider } from '@mmgc/ai';
import type { Db, DbOrTx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import { notImplemented } from './not-implemented';
import type { ColumnMapping, CommitResult, DetectedSheet, ImportBatchSummary, ImportIssueRow, ImportReport, MappingSuggestion } from './types';

export const IMPORT_MAX_BYTES = 20 * 1024 * 1024;
export const IMPORT_MIME_TYPES = {
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'text/csv': 'csv',
} as const;

/** S3 key of an uploaded import file (imports/ prefix, SSE). */
export const importS3Key = (batchId: string, ext: 'xlsx' | 'csv') => `imports/${batchId}.${ext}`;

/**
 * import.run: stores the file, creates the batch (DRAFT), detects sheets/headers. The same file (sha256) returns the
 * existing batch instead (`existing: true`). Audit 'import.uploaded'.
 */
export async function createImportBatch(
  _db: Db, _s3: S3Client, _actor: Actor, _file: { bytes: Uint8Array; name: string; mime: string },
): Promise<{ batchId: string; existing: boolean }> {
  return notImplemented('T5', 'createImportBatch');
}

/** Pure: header row (not always row 1), merged cells, spacer rows, subtotal rows. */
export function detectSheets(_bytes: Uint8Array, _mime: string): DetectedSheet[] {
  return notImplemented('T5', 'detectSheets');
}

/** Rules first, then a saved template, then AI (headers + maskSamples only) when `ai` is non-null. Nothing saved. */
export async function suggestImportMapping(_db: Db, _s3: S3Client, _ai: AiProvider | null, _actor: Actor, _batchId: string): Promise<MappingSuggestion[]> {
  return notImplemented('T5', 'suggestImportMapping');
}

/** A person confirms the mapping -> MAPPED. Optionally saves it as a named template. */
export async function saveImportMapping(
  _db: Db, _actor: Actor, _batchId: string, _mapping: ColumnMapping, _expectedVersion: number, _opts?: { templateName?: string },
): Promise<void> {
  return notImplemented('T5', 'saveImportMapping');
}

/** Parses every row, runs every local rule check, writes import_rows + import_issues + totals -> CHECKED. */
export async function runImportChecks(_db: Db, _s3: S3Client, _actor: Actor, _batchId: string): Promise<ImportReport> {
  return notImplemented('T5', 'runImportChecks');
}

/** AI plain-English summaries per issue group (when `ai` is non-null); suggestions only. */
export async function explainImportIssues(_db: Db, _ai: AiProvider, _actor: Actor, _batchId: string): Promise<ImportReport['explanations']> {
  return notImplemented('T5', 'explainImportIssues');
}

export async function getImportReport(_db: DbOrTx, _actor: Actor, _batchId: string): Promise<ImportReport> {
  return notImplemented('T5', 'getImportReport');
}

export async function listImportIssues(
  _db: DbOrTx, _actor: Actor, _batchId: string, _opts?: { severity?: ImportIssueRow['severity']; page?: number; pageSize?: number },
): Promise<{ rows: ImportIssueRow[]; total: number }> {
  return notImplemented('T5', 'listImportIssues');
}

/** A person resolves an issue (e.g. map an unknown staff name to an alias, or ignore a row). */
export async function resolveImportIssue(_db: Db, _actor: Actor, _issueId: string, _resolution: unknown): Promise<void> {
  return notImplemented('T5', 'resolveImportIssue');
}

/** import.commit (MD): no unresolved BLOCKERs -> ACCEPTED. */
export async function acceptImport(_db: Db, _actor: Actor, _batchId: string, _expectedVersion: number): Promise<void> {
  return notImplemented('T5', 'acceptImport');
}

/**
 * import.commit (MD), ACCEPTED only, one transaction: customers (+phones, vault, ensureCidCounterAbove), loans,
 * OPENING_BALANCE loan_events, staff_aliases, customer_events IMPORTED, audit 'import.committed' with batch totals;
 * then the post-commit check. A committed batch cannot be committed again.
 */
export async function commitImport(_db: Db, _actor: Actor, _batchId: string): Promise<CommitResult> {
  return notImplemented('T5', 'commitImport');
}

export async function listImportBatches(_db: DbOrTx, _actor: Actor): Promise<ImportBatchSummary[]> {
  return notImplemented('T5', 'listImportBatches');
}

/** The report as an .xlsx (counts, totals, every issue with sheet/row/column). */
export async function exportImportReportXlsx(_db: DbOrTx, _actor: Actor, _batchId: string): Promise<Uint8Array> {
  return notImplemented('T5', 'exportImportReportXlsx');
}
