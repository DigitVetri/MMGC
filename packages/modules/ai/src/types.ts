/** Document layouts the reader knows. Field names are what callers get back in `fields`. */
export const DOCUMENT_SCHEMAS = {
  /** Printed Aadhaar card. Never the full number: only its last 4 digits. */
  AADHAAR_CARD: { label: 'Aadhaar card', fields: ['name', 'dob', 'gender', 'careOf', 'address', 'pincode', 'aadhaarLast4'] },
  PAN_CARD: { label: 'PAN card', fields: ['name', 'fatherName', 'dob', 'pan'] },
  PASSBOOK: { label: 'bank passbook front page', fields: ['accountHolderName', 'bankName', 'branchName', 'ifsc', 'accountNumber'] },
  CHEQUE: { label: 'cancelled cheque', fields: ['accountHolderName', 'bankName', 'branchName', 'ifsc', 'accountNumber'] },
  /** Stage 5: a gold-loan receipt / pledge card of another lender (weights in grams, amounts in rupees, as printed). */
  LENDER_RECEIPT: {
    label: 'gold loan receipt of another lender',
    fields: ['lenderName', 'lenderLoanNo', 'loanDate', 'grossWeightGrams', 'netWeightGrams', 'itemCount', 'loanAmountRupees', 'closingAmountRupees'],
  },
  /** Stage 7: the receipt a bank / NBFC gives for gold MMGC pledges with it (DV 7.104 fields). */
  PLEDGE_RECEIPT: {
    label: 'gold loan receipt a bank or NBFC issued for pledged gold',
    fields: ['institutionName', 'pledgeNo', 'receiptDate', 'dueDate', 'amountRupees', 'ratePercentPerYear', 'chargesRupees', 'grossWeightGrams', 'netWeightGrams', 'itemCount', 'valuationRupees', 'nameOnReceipt'],
  },
} as const satisfies Record<string, { label: string; fields: readonly string[] }>;
export type DocumentSchemaName = keyof typeof DOCUMENT_SCHEMAS;
export const DOCUMENT_SCHEMA_NAMES = Object.keys(DOCUMENT_SCHEMAS) as DocumentSchemaName[];

/** Why the document is being read (shapes the instruction; never changes what is returned). */
export type DocumentReadPurpose = 'REGISTRATION' | 'DOCUMENT_UPLOAD' | 'LENDER_RECEIPT' | 'PLEDGE_RECEIPT';

export interface AiImage {
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';
  /** Base64 without a data: prefix. */
  dataBase64: string;
}

/** value null = not readable / not present. confidence 0..1. A person confirms every field before it is saved. */
export interface ExtractedField {
  value: string | null;
  confidence: number;
}

export interface ExtractDocumentInput {
  purpose: DocumentReadPurpose;
  images: AiImage[];
  schemaName: DocumentSchemaName;
}
export interface ExtractDocumentResult {
  /** Exactly the schema's fields. */
  fields: Record<string, ExtractedField>;
}

export interface TargetField {
  field: string;
  description: string;
}
export interface SuggestColumnMappingInput {
  headers: string[];
  /** header -> a few values already passed through maskSample. Never raw values. */
  maskedSamples: Record<string, string[]>;
  targetFields: TargetField[];
}
export interface ColumnMappingSuggestion {
  header: string;
  /** One of targetFields[].field, or null when no field fits. */
  field: string | null;
  confidence: number;
  reason: string;
}
export interface SuggestColumnMappingResult {
  /** One entry per input header, same order. */
  mappings: ColumnMappingSuggestion[];
}

export interface IssueGroup {
  code: string;
  severity: 'BLOCKER' | 'WARNING' | 'INFO';
  count: number;
  /** Masked example messages (no personal data). */
  examples: string[];
}
export interface ExplainIssuesInput {
  groups: IssueGroup[];
}
export interface IssueSummary {
  code: string;
  summary: string;
  /** A suggestion only — never applied without a person choosing it. */
  suggestedFix: string | null;
}
export interface ExplainIssuesResult {
  summaries: IssueSummary[];
}

/**
 * Stage 3b (product owner 2 Dec; controller 3 Dec): which scheme fits an imported loan. No personal data — the Excel
 * monthly rate, the principal and the company's ready schemes only. A suggestion: never applied, never pre-selected.
 */
export interface SuggestSchemeInput {
  sheetRateBpsPerMonth: number | null;
  principalPaise: string;
  schemes: { code: string; name: string; monthlyRateBps: number | null }[];
}
export interface SuggestSchemeResult {
  /** One of the offered codes, or null when none fits. */
  schemeCode: string | null;
  reason: string;
  confidence: number;
}

/** Who/what the call is for; stored in ai_calls (never the payload). */
export interface AiCallContext {
  actorStaffId?: string | null;
  entityType?: string | null;
  entityId?: string | null;
}

/** Stage 10 · D: reference photos (taken when the gold was pledged) and the new photos (now). */
export interface ComparePhotosInput { reference: AiImage[]; current: AiImage[] }
export interface ComparePhotosResult { verdict: 'SAME' | 'DIFFERENT' | 'UNSURE'; confidence: number; note: string }

/** Stage 10 · E: what a staff member said (already text — the phone's speech recognition; no audio is sent). */
export interface StructureNoteInput { text: string; today: string }
export interface StructureNoteResult {
  note: string; language: 'en' | 'ta' | 'mixed';
  amounts: { rupees: string; what: string }[]; dates: { date: string; what: string }[]; nextSteps: string[];
}

/** Stage 10 · F: figure keys and labels only — the values never go to AI (the verifier fills them in). */
export interface WriteBriefInput { figures: { key: string; label: string }[]; date: string }
export interface WriteBriefResult { lines: string[] }
export interface RouteQuestionInput { question: string; today: string; tools: { name: string; description: string; args: string[] }[] }
export interface RouteQuestionResult { tool: string | null; args: Record<string, string>; reason: string }

export interface AiProvider {
  readonly name: string;
  writeBrief(input: WriteBriefInput, ctx?: AiCallContext): Promise<WriteBriefResult>;
  routeQuestion(input: RouteQuestionInput, ctx?: AiCallContext): Promise<RouteQuestionResult>;
  structureNote(input: StructureNoteInput, ctx?: AiCallContext): Promise<StructureNoteResult>;
  compareJewelPhotos(input: ComparePhotosInput, ctx?: AiCallContext): Promise<ComparePhotosResult>;
  extractDocument(input: ExtractDocumentInput, ctx?: AiCallContext): Promise<ExtractDocumentResult>;
  suggestColumnMapping(input: SuggestColumnMappingInput, ctx?: AiCallContext): Promise<SuggestColumnMappingResult>;
  explainIssues(input: ExplainIssuesInput, ctx?: AiCallContext): Promise<ExplainIssuesResult>;
  suggestScheme(input: SuggestSchemeInput, ctx?: AiCallContext): Promise<SuggestSchemeResult>;
}
