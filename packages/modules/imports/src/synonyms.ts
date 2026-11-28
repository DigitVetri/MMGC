/**
 * Rule-based column mapping: header spellings seen in MMGC-style sheets (MASTER: S.No, CID, Nick name, Type,
 * Sub head, Principal, Int/EMI, ROI, Loan date, Bill date, Pending principal, Pending int, Months, Closing, Due now,
 * DIFF/LTV, Last paid date/amt, Contact, Follow by, Support by …). Headers are compared in a normalised form
 * (lower case, letters and digits only).
 */
import type { ImportTargetField, MappingSuggestion } from './types';
import { IMPORT_TARGET_FIELDS } from './types';

export const FIELD_SYNONYMS: Record<ImportTargetField, string[]> = {
  sno: ['s.no', 'sno', 'sl.no', 'sl no', 'slno', 's no', 'sr no', 'sr.no', 'serial no', 'serial number', 'serial', '#', 'no', 's.no.'],
  cid: ['cid', 'c.id', 'customer id', 'cust id', 'custid', 'customer no', 'cust no', 'customer code', 'cust code', 'cid no'],
  customerName: ['name', 'full name', 'customer name', 'cust name', 'customer', 'customer full name', 'borrower', 'borrower name', 'party name', 'party', 'client name'],
  nickname: ['nick name', 'nickname', 'short name', 'nick'],
  aadhaarName: ['aadhaar name', 'aadhar name', 'name as per aadhaar', 'name as per aadhar', 'name in aadhaar', 'name in aadhar', 'name on aadhaar'],
  phone: ['contact', 'contact no', 'contact number', 'phone', 'phone no', 'phone number', 'mobile', 'mobile no', 'mobile number', 'mob', 'mob no', 'cell', 'cell no', 'contact 1', 'mobile 1', 'phone 1'],
  altPhone: ['alt phone', 'alternate phone', 'alternate mobile', 'alt mobile', 'alt contact', 'alternate contact', 'mobile 2', 'phone 2', 'contact 2', 'other phone', 'second mobile'],
  aadhaar: ['aadhaar', 'aadhar', 'aadhaar no', 'aadhar no', 'aadhaar number', 'aadhar number', 'uid', 'uid no', 'aadhaar card', 'aadhar card', 'aadhaar card no', 'aadhar card no'],
  pan: ['pan', 'pan no', 'pan number', 'pan card', 'pan card no'],
  dob: ['dob', 'd.o.b', 'date of birth', 'birth date', 'birthday'],
  address: ['address', 'addr', 'residential address', 'customer address', 'full address'],
  branch: ['branch', 'branch code', 'branch name', 'br'],
  concern: ['concern', 'company', 'firm', 'concern code', 'company code'],
  loanType: ['type', 'loan type', 'scheme type', 'category', 'product', 'loan category'],
  subHead: ['sub head', 'subhead', 'sub-head', 'sub head no', 'loan no', 'loan number', 'loan id', 'sub head (loan no + vehicle no)', 'sub head loan no vehicle no', 'loan no / vehicle no'],
  loanDate: ['loan date', 'date', 'loan dt', 'date of loan', 'disbursed date', 'disbursal date', 'disbursement date', 'open date', 'opening date', 'start date'],
  billDate: ['bill date', 'bill dt', 'billing date', 'due date'],
  principal: ['principal', 'principal amount', 'principal amt', 'loan amount', 'loan amt', 'amount', 'amt', 'sanctioned amount', 'disbursed amount'],
  pendingPrincipal: ['pending principal', 'pending prin', 'principal pending', 'principal pending amt', 'principal pending amount', 'balance principal', 'principal balance', 'outstanding principal', 'os principal', 'o/s principal', 'pending principal amount', 'pending principal amt', 'bal principal'],
  pendingInterest: ['pending int', 'pending interest', 'interest pending', 'int pending', 'pending int amt', 'pending interest amount', 'outstanding interest', 'os interest', 'o/s interest', 'due interest', 'interest due', 'int due', 'bal interest', 'balance interest'],
  interestOrEmi: ['int/emi', 'int emi', 'interest/emi', 'interest emi', 'emi', 'emi amount', 'monthly interest', 'monthly emi', 'int amt', 'interest amount'],
  roi: ['roi', 'rate', 'interest rate', 'rate of interest', 'int rate', 'int %', 'interest %', 'roi %', 'roi (%)', 'rate %'],
  monthsDue: ['months', 'months due', 'pending months', 'no of months', 'no. of months', 'month', 'mths', 'due months'],
  closingAmount: ['closing', 'closing amount', 'closing amt', 'closing balance', 'total to close', 'settlement amount'],
  dueNow: ['due now', 'due', 'current due', 'due amount', 'amount due', 'now due', 'total due'],
  lastPaidDate: ['last paid date', 'last paid dt', 'last payment date', 'last paid on', 'lpd', 'last paid'],
  lastPaidAmount: ['last paid amt', 'last paid amount', 'last payment amount', 'last payment amt', 'lpa'],
  lastPaid: ['last paid date/amt', 'last paid date / amt', 'last paid date & amt', 'last paid date and amount', 'last paid (date/amt)', 'last paid date amt', 'last paid date/amount'],
  asOfDate: ['as of', 'as on', 'as of date', 'as on date', 'balance date', 'balance as on', 'as at'],
  vehicleNo: ['vehicle no', 'vehicle number', 'vehicle reg no', 'reg no', 'registration no', 'vehicle', 'veh no'],
  vehicleName: ['vehicle name', 'vehicle model', 'model', 'make', 'make/model', 'vehicle make'],
  followBy: ['follow by', 'follow up by', 'followup by', 'followed by', 'follow', 'follow-up', 'follow up', 'follow by staff'],
  support: ['support by', 'support', 'support staff', 'supported by', 'support person'],
  ltv: ['diff', 'ltv', 'diff/ltv', 'diff ltv', 'ltv %', 'ltv diff', 'difference'],
  remarks: ['remarks', 'remark', 'notes', 'note', 'comments', 'comment'],
};

/** Lower case, "&" -> "and", only letters and digits. */
export function normaliseHeader(h: string): string {
  return h.toLowerCase().replace(/&/g, 'and').replace(/[^\p{L}\p{N}]+/gu, '');
}

const EXACT = new Map<string, ImportTargetField>();
const PREFIXES: { syn: string; field: ImportTargetField }[] = [];
for (const [field, list] of Object.entries(FIELD_SYNONYMS) as [ImportTargetField, string[]][]) {
  for (const s of list) {
    const n = normaliseHeader(s);
    if (n === '') continue;
    if (!EXACT.has(n)) EXACT.set(n, field);
    if (n.length >= 4) PREFIXES.push({ syn: n, field });
  }
}
// Longest first, so "pendingprincipal" wins over "principal".
PREFIXES.sort((a, b) => b.syn.length - a.syn.length);

const fieldLabel = (f: ImportTargetField) => IMPORT_TARGET_FIELDS.find((x) => x.field === f)?.description ?? f;

/** The synonym table's answer for one header (null = no rule knows it). */
export function ruleMatch(header: string): { field: ImportTargetField; confidence: number; reason: string } | null {
  const n = normaliseHeader(header);
  if (n === '') return header.trim() === '#' ? { field: 'sno', confidence: 0.9, reason: 'Header "#" is the serial number' } : null;
  const exact = EXACT.get(n);
  if (exact) return { field: exact, confidence: 1, reason: `Known header for ${fieldLabel(exact)}` };
  const prefix = PREFIXES.find((p) => n.startsWith(p.syn));
  if (prefix) return { field: prefix.field, confidence: 0.85, reason: `Header starts with a known name for ${fieldLabel(prefix.field)}` };
  return null;
}

/**
 * Rule suggestions for one sheet. Each field is used by at most one column: a second phone column becomes the
 * alternate phone; any other repeat is left unmapped with a reason, for a person to decide.
 */
export function suggestByRules(sheet: string, headers: string[]): MappingSuggestion[] {
  const taken = new Map<ImportTargetField, string>();
  const matches = headers.map((h) => ({ h, m: ruleMatch(h) }));
  // Stronger matches claim their field first; ties keep sheet order.
  const order = matches.map((x, i) => i).sort((a, b) => (matches[b]!.m?.confidence ?? 0) - (matches[a]!.m?.confidence ?? 0) || a - b);
  const out: MappingSuggestion[] = headers.map((header) => ({ sheet, header, field: null, confidence: 0, source: 'NONE', reason: 'No known header name matches; choose a field or leave it out.' }));
  for (const i of order) {
    const { h, m } = matches[i]!;
    if (!m) continue;
    let field: ImportTargetField = m.field;
    if (taken.has(field) && field === 'phone' && !taken.has('altPhone')) field = 'altPhone';
    if (taken.has(field)) {
      out[i] = { sheet, header: h, field: null, confidence: 0, source: 'NONE', reason: `Also looks like ${fieldLabel(m.field)}, but column "${taken.get(m.field)}" is already used for it. Choose one.` };
      continue;
    }
    taken.set(field, h);
    out[i] = { sheet, header: h, field, confidence: m.confidence, source: 'RULE', reason: field === m.field ? m.reason : 'Second phone column: used as the alternate phone' };
  }
  return out;
}
