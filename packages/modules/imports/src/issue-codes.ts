/**
 * Every issue the importer can raise. Messages are built from sheet / row / column, CIDs, loan numbers, amounts and
 * staff names only — never a customer's name, phone, Aadhaar or PAN. `about` is a fixed, data-free description used
 * when asking the AI to explain a group of issues.
 */
import type { ImportIssueSeverity } from '@mmgc/domain';
import { scrubText } from '@mmgc/platform';

export type IssueScope = 'ROW' | 'CUSTOMER' | 'SHEET' | 'BATCH' | 'STAFF';

export interface IssueCodeInfo {
  severity: ImportIssueSeverity;
  scope: IssueScope;
  /** A person may accept it as described in the message (what the import then does). */
  canAccept: boolean;
  /** A person may leave the row (ROW) or the customer's rows (CUSTOMER) out of the import. */
  canExclude: boolean;
  /** Suggested fix shown with the issue. */
  fix: string;
  /** Data-free description for AI explanations. */
  about: string;
  /** A person must decide each issue on its own (no "accept all"). */
  perRowOnly?: boolean;
}

const row = (severity: ImportIssueSeverity, fix: string, about: string, o: Partial<IssueCodeInfo> = {}): IssueCodeInfo => ({
  severity, scope: 'ROW', canAccept: severity !== 'BLOCKER', canExclude: true, fix, about, ...o,
});
const customer = (severity: ImportIssueSeverity, fix: string, about: string, o: Partial<IssueCodeInfo> = {}): IssueCodeInfo => ({
  severity, scope: 'CUSTOMER', canAccept: severity !== 'BLOCKER', canExclude: true, fix, about, ...o,
});
const sheet = (severity: ImportIssueSeverity, fix: string, about: string, o: Partial<IssueCodeInfo> = {}): IssueCodeInfo => ({
  severity, scope: 'SHEET', canAccept: severity !== 'BLOCKER', canExclude: false, fix, about, ...o,
});

export const ISSUE_CODES = {
  // Sheet / batch level
  SHEET_UNREADABLE: sheet('INFO', 'If this sheet holds loans, add a header row (CID, Sub head, Pending principal …) and upload again.', 'A sheet had no header row the importer could find, so it is not imported.'),
  HIDDEN_SHEET: sheet('INFO', 'Check whether the hidden sheet should be imported.', 'A sheet is hidden in Excel; hidden sheets are left out unless a person ticks them.'),
  SHEET_NOT_IMPORTED: sheet('INFO', 'Map its columns if this sheet should be imported.', 'A sheet was left out of the mapping, so none of its rows are imported.'),
  UNMAPPED_COLUMN: sheet('INFO', 'Map the column to a field if its data should be kept.', 'A column is not mapped to any field; its values stay in the stored copy of the file but are not imported.'),
  MISSING_REQUIRED_COLUMN: sheet('BLOCKER', 'Map a column to this field, or leave the sheet out of the import.', 'A sheet that is being imported has no column for a field every loan needs (CID, customer name, sub head, pending principal).', { canAccept: false }),
  MISSING_COLUMN: sheet('WARNING', 'Map a column to this field if the sheet has it.', 'A useful column (principal, pending interest) is missing; the message says what the import does instead.'),
  INFERRED_VALUES: sheet('INFO', 'Add the column to the sheet if the inferred value is wrong.', 'A value (loan type, concern, branch) was not in the row and was taken from the sheet name, the loan number or the default chosen at mapping.'),
  MISSING_AS_OF_DATE: { severity: 'BLOCKER', scope: 'BATCH', canAccept: false, canExclude: false, fix: 'Enter the "balances as of" date on the mapping step, or map an as-of date column.', about: 'No date says when the pending balances were worked out.' },
  // Row level
  MISSING_CID: row('BLOCKER', 'Type the CID in the sheet and upload again, or leave the row out.', 'A loan row has no customer id (CID).'),
  BAD_CID: row('BLOCKER', 'Correct the CID (CID followed by digits, e.g. CID0187) and upload again, or leave the row out.', 'A CID cell does not look like a customer id.'),
  CID_REFORMATTED: row('INFO', 'Nothing to do if the new form is right.', 'A CID was written slightly differently (e.g. CID-187) and was written in the standard form (CID0187).'),
  CID_CARRIED_DOWN: row('WARNING', 'Type the CID on every loan row if this is wrong.', 'A loan row had no CID and the CID from the row above (same customer block) was used.'),
  MISSING_SUB_HEAD: row('BLOCKER', 'Type the loan number (sub head) in the sheet and upload again, or leave the row out.', 'A loan row has no loan number (sub head).'),
  DUPLICATE_LOAN_NUMBER: row('BLOCKER', 'Remove the repeated row from the sheet (or leave out one of the sheets that repeat it).', 'The same loan number appears twice in the import for the same concern.'),
  LOAN_ALREADY_EXISTS: row('BLOCKER', 'This loan is already in the system. Leave the row out, or import into a fresh database.', 'A loan number already exists in the database for the same concern.'),
  BAD_AMOUNT: row('BLOCKER', 'Correct the amount (digits, optional commas and paise) and upload again, or leave the row out.', 'An amount cell could not be read as rupees.'),
  NEGATIVE_AMOUNT: row('BLOCKER', 'Pending amounts cannot be negative. Correct the sheet, or leave the row out.', 'A principal or pending amount is negative.'),
  AMOUNT_ROUNDED: row('INFO', 'Nothing to do unless the paise are wrong.', 'An amount had more than two decimals and was rounded to the paisa.'),
  MERGED_AMOUNT: row('WARNING', 'Unmerge the cells and give each loan and column its own amount.', 'An amount cell was merged across several rows or columns; it is counted once, where it was typed, and the other merged cells are taken as empty.'),
  MISSING_PENDING_PRINCIPAL: row('BLOCKER', 'Fill the pending principal (0 if fully paid) and upload again, or leave the row out.', 'A loan row has no pending principal.'),
  MISSING_PRINCIPAL: row('WARNING', 'Fill the original principal in the sheet if it is known.', 'A loan row has no original principal; the pending principal is recorded as the principal.'),
  EMPTY_PENDING_INTEREST: row('INFO', 'Fill the pending interest if it is not zero.', 'A loan row has no pending interest; ₹0 is recorded.'),
  UNKNOWN_LOAN_TYPE: row('BLOCKER', 'Use one of GOLD, UNSECURED, BIKE, CAR in the Type column and upload again, or leave the row out.', 'A loan type value is not one the system knows.'),
  MISSING_LOAN_TYPE: row('BLOCKER', 'Fill the Type column (GOLD, UNSECURED, BIKE, CAR) and upload again, or leave the row out.', 'A loan row has no loan type and none could be taken from the sheet name or loan number.'),
  UNKNOWN_CONCERN: row('BLOCKER', 'Write a concern code that is set up (e.g. AP, GRC, MAX) or a loan number with its prefix (GRC 5970) in the sheet, or leave the row out. First check that the row really is a loan and not a total or a note.', 'The concern (company) of a loan could not be told.'),
  UNKNOWN_BRANCH: row('WARNING', 'Use a branch code that is set up, or add the branch first.', 'A branch value is not a known branch; the default branch is used.'),
  BAD_DATE: row('WARNING', 'Write the date as day-month-year (e.g. 12-01-2024) and upload again if it matters.', 'A date cell could not be read; the date is left empty.'),
  FUTURE_DATE: row('WARNING', 'Check the date in the sheet.', 'A date is later than today or than the balance date.'),
  IMPLAUSIBLE_DATE: row('WARNING', 'Check the date in the sheet (a typing mistake in the year?).', 'A date is before 1950, or a date of birth gives an age under 18 or over 100.'),
  BAD_AS_OF_DATE: row('BLOCKER', 'Correct the as-of date (not in the future) and upload again, or leave the row out.', 'The balance as-of date of a row is unreadable or in the future.'),
  BAD_ROI: row('WARNING', 'Write the rate as a percent per month (e.g. 2 or 2%).', 'A rate of interest could not be read; it is left empty.'),
  ROI_HIGH: row('WARNING', 'If this is a yearly rate, divide by 12 in the sheet.', 'A monthly rate of interest is above 6%, which looks like a yearly rate.'),
  ROI_LOW: row('WARNING', 'Write the rate as a percent per month (2 or 2%), not as a fraction (0.02).', 'A monthly rate of interest is below 1%, which looks like a fraction written instead of a percent.'),
  FORMULA_NOT_CALCULATED: row('WARNING', 'Open the file in Excel, let it calculate, save it, and upload it again.', 'An amount cell holds a formula whose result was never saved, so its value is unknown.'),
  BAD_MONTHS: row('WARNING', 'Write the months due as a whole number.', 'Months due could not be read; it is left empty.'),
  BAD_PHONE: row('WARNING', 'Correct the number to a 10-digit mobile if it should be saved.', 'A contact number is not a 10-digit Indian mobile number and is not saved.'),
  AADHAAR_LENGTH: row('WARNING', 'Correct the Aadhaar number (12 digits) if it should be stored.', 'An Aadhaar cell does not have 12 digits; it is not stored.'),
  AADHAAR_INVALID: row('WARNING', 'Check the Aadhaar number for a typing mistake.', 'An Aadhaar number fails the check-digit test; it is not stored.'),
  AADHAAR_MASKED: row('INFO', 'Nothing to do; the full number can be added at KYC.', 'The sheet shows only the last 4 digits of an Aadhaar; only those are kept.', { canExclude: false }),
  BAD_PAN: row('WARNING', 'Correct the PAN (e.g. ABCPE1234F) if it should be stored.', 'A PAN cell is not a valid PAN; it is not stored.'),
  ROW_SKIPPED: row('INFO', 'Nothing to do if the row is a note or title.', 'A row had no CID, loan number or amounts (a title or note) and is not imported.', { canExclude: false }),
  REPEATED_HEADER: row('INFO', 'Nothing to do.', 'The header row was printed again further down the sheet; it is skipped.', { canExclude: false }),
  // Subtotals
  SUBTOTAL_MISMATCH: customer('BLOCKER', 'Correct the loan amounts or the subtotal in the sheet and upload again. If the loan rows are right, accept to import them as they are.', 'A customer subtotal row in the sheet does not equal the sum of that customer\'s loan rows, to the paisa.', { canAccept: true }),
  SHEET_TOTAL_MISMATCH: sheet('BLOCKER', 'Check for missing or extra rows. If the loan rows are right, accept to import them as they are.', 'A grand total row does not equal the sum of the sheet\'s loan rows.', { canAccept: true }),
  IMPLICIT_SUBTOTAL: row('BLOCKER', 'Accept only if the row really is a subtotal ("yes, this row is a subtotal"). If it is a loan, add its loan number in the sheet and upload again.', 'A row with amounts but no loan number looks like a customer subtotal (it adds up to the loans above it, or S.No and type are empty); a person must confirm it row by row.', { canAccept: true, canExclude: false, perRowOnly: true }),
  SUBTOTAL_UNREADABLE: row('WARNING', 'Correct the subtotal amount if it should be checked.', 'A subtotal cell could not be read, so that subtotal is not checked.', { canExclude: false }),
  // Customer level
  MISSING_CUSTOMER_NAME: customer('BLOCKER', 'Fill the customer name on at least one row, or map the name column.', 'A customer has no name on any row.'),
  CONFLICTING_CUSTOMER_DETAILS: customer('WARNING', 'Make the rows agree in the sheet if the first value is wrong.', 'Rows of the same CID give different customer details; the first row\'s value is used.'),
  CONFLICTING_AADHAAR: customer('BLOCKER', 'Correct the Aadhaar numbers so the rows agree. Accept to import the customer without an Aadhaar number.', 'Rows of the same CID give different Aadhaar numbers.', { canAccept: true }),
  TOO_MANY_PHONES: customer('WARNING', 'Keep the customer\'s main numbers in the sheet, or add the others later on the customer page.', 'A customer has more mobile numbers than the MD\'s limit per customer; only the first ones up to the limit are saved.', { canExclude: false }),
  // m6: if both are imported, both are marked "possible duplicate" with the other CID.
  DUPLICATE_AADHAAR: customer('WARNING', 'Check whether these CIDs are the same person. If both are imported, both are marked "possible duplicate".', 'The same Aadhaar number appears under two different CIDs.'),
  // I2: never a silent second record. Accept = a separate customer, flagged as an overridden duplicate with the reason.
  AADHAAR_ALREADY_REGISTERED: customer('BLOCKER', 'If it is the same person, leave this customer out. If it is a different person, accept with the reason; the customer is then marked "possible duplicate".', 'An Aadhaar number in the sheet already belongs to a customer in the system.', { canAccept: true }),
  DUPLICATE_PAN: customer('WARNING', 'Check whether these CIDs are the same person. If both are imported, both are marked "possible duplicate".', 'The same PAN appears under two different CIDs.'),
  PAN_ALREADY_REGISTERED: customer('BLOCKER', 'If it is the same person, leave this customer out. If it is a different person, accept with the reason; the customer is then marked "possible duplicate".', 'A PAN in the sheet already belongs to a customer in the system.', { canAccept: true }),
  DUPLICATE_PHONE: customer('INFO', 'Nothing to do if they are family or share a shop phone.', 'Two CIDs in the sheet have a mobile number in common.', { canExclude: false }),
  PHONE_ALREADY_REGISTERED: customer('INFO', 'Nothing to do if they are family or share a shop phone; otherwise check whether this customer is already registered.', 'A mobile number in the sheet is already saved for a customer in the system.', { canExclude: false }),
  CUSTOMER_ALREADY_EXISTS: customer('BLOCKER', 'This CID already exists. Leave its rows out, or import into a fresh database.', 'A CID in the sheet already exists in the database.'),
  // Staff
  UNKNOWN_STAFF: { severity: 'WARNING', scope: 'STAFF', canAccept: true, canExclude: false, fix: 'Choose the staff member this name means (it is saved as an alias), or accept to import the loans without that staff link.', about: 'A follow-by or support name in the sheet does not match any staff member or saved alias.' },
} as const satisfies Record<string, IssueCodeInfo>;

export type IssueCode = keyof typeof ISSUE_CODES;

/**
 * A sheet value placed in a message: trimmed, at most 40 characters, any Aadhaar/PAN scrubbed and long digit runs
 * masked (never a phone, Aadhaar or PAN).
 */
export function quoteValue(v: string): string {
  const t = scrubText(v.replace(/\s+/g, ' ').trim()).replace(/[A-Za-z]{5}\d{4}[A-Za-z]/g, '***').replace(/\d{6,}/g, (m) => 'X'.repeat(m.length));
  return `"${t.length > 40 ? `${t.slice(0, 39)}…` : t}"`;
}
