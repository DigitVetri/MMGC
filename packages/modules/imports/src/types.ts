import type { ImportBatchStatus, ImportIssueSeverity, LoanType } from '@mmgc/domain';

/**
 * Fields a sheet column can map to (the AI and the rule-based synonyms choose from these). T5 may add fields;
 * keep names stable once mapping templates are saved.
 */
export const IMPORT_TARGET_FIELDS = [
  { field: 'cid', description: 'Customer id like CID0187' },
  { field: 'sno', description: 'S.No serial number from the sheet' },
  { field: 'customerName', description: 'Customer full name' },
  { field: 'nickname', description: 'Short name / nickname' },
  { field: 'phone', description: 'Mobile number (10 digits)' },
  { field: 'altPhone', description: 'Second mobile number' },
  { field: 'aadhaar', description: 'Aadhaar number (12 digits)' },
  { field: 'pan', description: 'PAN number' },
  { field: 'dob', description: 'Date of birth' },
  { field: 'address', description: 'Address' },
  { field: 'concern', description: 'Concern / company code: AP, GRC, MAX' },
  { field: 'loanType', description: 'Loan type: gold, unsecured, bike, car' },
  { field: 'subHead', description: 'Loan number / sub head, e.g. GRC 5970' },
  { field: 'loanDate', description: 'Loan date' },
  { field: 'billDate', description: 'Bill date' },
  { field: 'principal', description: 'Loan amount / principal (rupees)' },
  { field: 'pendingPrincipal', description: 'Pending / outstanding principal (rupees)' },
  { field: 'pendingInterest', description: 'Pending interest or INT/EMI due (rupees)' },
  { field: 'roi', description: 'Rate of interest per month (%)' },
  { field: 'monthsDue', description: 'Months due / pending months' },
  { field: 'lastPaidDate', description: 'Last paid date' },
  { field: 'lastPaidAmount', description: 'Last paid amount (rupees)' },
  { field: 'asOfDate', description: 'Balance as-of date' },
  { field: 'vehicleNo', description: 'Vehicle registration number' },
  { field: 'vehicleName', description: 'Vehicle make / model' },
  { field: 'followBy', description: 'Follow-by staff name' },
  { field: 'support', description: 'Support staff name' },
  { field: 'ltv', description: 'DIFF / LTV column (informational)' },
  { field: 'remarks', description: 'Remarks / notes' },
  // Added by T5 (keep names stable once templates are saved).
  { field: 'aadhaarName', description: 'Name exactly as printed on the Aadhaar' },
  { field: 'branch', description: 'Branch code or name the customer belongs to' },
  { field: 'interestOrEmi', description: 'INT/EMI: monthly interest or EMI amount (rupees)' },
  { field: 'closingAmount', description: 'Closing amount to settle the loan today (rupees)' },
  { field: 'dueNow', description: 'Amount due now (rupees)' },
  { field: 'lastPaid', description: 'Last paid date and amount in one cell, e.g. 12-01-2024 / 5000' },
] as const;
export type ImportTargetField = (typeof IMPORT_TARGET_FIELDS)[number]['field'];

/** Columns whose cell values are encrypted (encryptSecret(value, importCellAad(batchId, rowIndex, field))) in import_rows. */
export const SENSITIVE_IMPORT_FIELDS: readonly ImportTargetField[] = ['aadhaar', 'pan'];

/**
 * Associated data for one encrypted import cell: binds the ciphertext to its batch, row and field, so a value cannot
 * be moved to another row or column unnoticed. `rowIndex` is the row's import_rows.row_number (1-based Excel row).
 */
export function importCellAad(batchId: string, rowIndex: number, field: ImportTargetField): string {
  if (batchId === '') throw new Error('importCellAad needs the batch id');
  if (!Number.isSafeInteger(rowIndex) || rowIndex < 0) throw new Error('importCellAad needs a whole-number row index');
  return `import:${batchId}:${rowIndex}:${field}`;
}

export interface DetectedSheet {
  sheet: string;
  /** 1-based row of the header. */
  headerRow: number;
  headers: string[];
  dataRowCount: number;
}

/** sheet -> header -> target field (null = ignore the column). */
export type ColumnMapping = Record<string, Record<string, ImportTargetField | null>>;

export interface MappingSuggestion {
  sheet: string;
  header: string;
  field: ImportTargetField | null;
  confidence: number;
  /** RULE (synonym table), AI, TEMPLATE, or NONE. */
  source: 'RULE' | 'AI' | 'TEMPLATE' | 'NONE';
  reason: string;
}

export interface ImportIssueRow {
  id: string;
  severity: ImportIssueSeverity;
  code: string;
  sheet: string | null;
  rowNumber: number | null;
  column: string | null;
  message: string;
  suggestion: unknown;
  resolution: unknown;
  resolved: boolean;
}

/** Totals; paise as bigint in code (strings in jsonb). */
export interface ImportTotals {
  customers: number;
  loans: number;
  byType: Record<LoanType, { loans: number; principalPaise: bigint; pendingPrincipalPaise: bigint; pendingInterestPaise: bigint }>;
  /** cid -> sheet subtotal (pending principal + interest), for the post-commit check. */
  perCustomerPaise: Record<string, bigint>;
}

export interface ImportBatchSummary {
  id: string;
  fileName: string;
  status: ImportBatchStatus;
  uploadedByName: string;
  uploadedAt: Date;
  acceptedByName: string | null;
  committedAt: Date | null;
  version: number;
}

export interface ImportReport {
  batch: ImportBatchSummary;
  sheets: DetectedSheet[];
  totals: ImportTotals | null;
  issueCounts: Record<ImportIssueSeverity, number>;
  unresolvedBlockers: number;
  /** AI summaries per issue code (when AI is on). */
  explanations: { code: string; summary: string; suggestedFix: string | null }[];
}

export interface CommitResult {
  customersCreated: number;
  loansCreated: number;
  aliasesCreated: number;
  /** Post-commit recompute: cids whose DB total differs from the sheet (must be empty). */
  mismatches: { cid: string; sheetPaise: bigint; dbPaise: bigint }[];
}
