export const IMPORT_BATCH_STATUSES = ['DRAFT', 'MAPPED', 'CHECKED', 'ACCEPTED', 'COMMITTED', 'FAILED'] as const;
export type ImportBatchStatus = (typeof IMPORT_BATCH_STATUSES)[number];

export const IMPORT_ISSUE_SEVERITIES = ['BLOCKER', 'WARNING', 'INFO'] as const;
export type ImportIssueSeverity = (typeof IMPORT_ISSUE_SEVERITIES)[number];

/** What a sheet row turned out to be. */
export const IMPORT_ROW_KINDS = ['DATA', 'SUBTOTAL', 'IGNORED'] as const;
export type ImportRowKind = (typeof IMPORT_ROW_KINDS)[number];
