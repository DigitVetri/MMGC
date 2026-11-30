/**
 * Turns checked import rows + the person's decisions on issues into what the commit writes. Pure.
 * Decisions honoured: EXCLUDE (a row, or every row of a customer), ACCEPT on CONFLICTING_AADHAAR (no Aadhaar stored),
 * MAP_ALIAS (a sheet spelling becomes a staff alias and links the loans).
 */
import { normaliseName, type LoanType } from '@mmgc/domain';
import type { NormalisedLoan } from './checks';
import type { IssueSuggestion } from './checks';

export type IssueResolution =
  | { action: 'ACCEPT'; reason: string }
  | { action: 'EXCLUDE'; reason: string }
  | { action: 'MAP_ALIAS'; staffId: string; staffName?: string; reason?: string | null };

export interface PlanRow { id: string; sheet: string; rowNumber: number; normalised: NormalisedLoan }
export interface PlanIssue { code: string; sheet: string | null; rowNumber: number | null; suggestion: IssueSuggestion | null; resolution: IssueResolution | null }

export interface PlannedCustomer {
  cid: string;
  legacySno: string | null;
  branchCode: string | null;
  fullName: string;
  nickname: string | null;
  aadhaarName: string | null;
  dob: string | null;
  address: string;
  phones: string[];
  /** Sealed import cell (decrypt with the row's AAD) of the Aadhaar to vault, if any. */
  aadhaar: { enc: string; rowIndex: number } | null;
  aadhaarLast4: string | null;
  pan: { enc: string; rowIndex: number } | null;
  /** Reason given when a person accepted that this customer's Aadhaar / PAN is already registered (a different person). */
  duplicateOverrideReason: string | null;
  /** m5: the exact customers accepted as "a different person" per number kind (the commit re-check skips only these). */
  acceptedOwners: { AADHAAR: string[]; PAN: string[] };
  firstSheet: string;
  firstRow: number;
  loans: PlannedLoan[];
}

export interface PlannedLoan {
  rowId: string;
  sheet: string;
  rowNumber: number;
  cid: string;
  concernCode: string;
  type: LoanType;
  subHead: string;
  legacySno: string | null;
  principalPaise: bigint;
  pendingPrincipalPaise: bigint;
  pendingInterestPaise: bigint;
  roiBps: number | null;
  loanDate: string | null;
  billDate: string | null;
  vehicleNo: string | null;
  vehicleName: string | null;
  followByStaffId: string | null;
  supportStaffId: string | null;
  asOfDate: string;
  monthsDue: number | null;
  lastPaidDate: string | null;
  lastPaidPaise: bigint | null;
  legacyTerms: Record<string, string | number | null>;
}

export interface CommitPlan {
  customers: PlannedCustomer[];
  aliases: { alias: string; aliasNormalised: string; staffId: string }[];
  excludedRows: number;
}

/** A row reached the commit without something every loan needs: the checks must have missed it. */
export class UnimportableRowError extends Error {
  constructor(sheet: string, row: number, what: string) {
    super(`Sheet "${sheet}" row ${row} cannot be imported (${what}). Run the checks again.`);
    this.name = 'UnimportableRowError';
  }
}

const big = (s: string | null) => (s === null ? null : BigInt(s));

/** Accepting one of these says "a different person": the customer is imported flagged DUPLICATE_OVERRIDDEN (I2). */
const ALREADY_REGISTERED_CODES: ReadonlySet<string> = new Set(['AADHAAR_ALREADY_REGISTERED', 'PAN_ALREADY_REGISTERED']);
const ALREADY_REGISTERED_KIND: Record<string, 'AADHAAR' | 'PAN'> = { AADHAAR_ALREADY_REGISTERED: 'AADHAAR', PAN_ALREADY_REGISTERED: 'PAN' };

export function buildCommitPlan(input: {
  rows: PlanRow[]; issues: PlanIssue[]; staffByNorm: Map<string, string>;
  /** Mobiles kept per customer (MD setting customers.limits.phonesPerCustomer); 5 when not given. */
  maxPhones?: number;
}): CommitPlan {
  const maxPhones = input.maxPhones ?? 5;
  const excludedRows = new Set<string>();
  const excludedCids = new Set<string>();
  const noAadhaar = new Set<string>();
  const duplicateOverride = new Map<string, string>();
  const acceptedOwners = new Map<string, { AADHAAR: string[]; PAN: string[] }>();
  const staffByNorm = new Map(input.staffByNorm);
  const aliases: CommitPlan['aliases'] = [];
  for (const i of input.issues) {
    const r = i.resolution;
    if (!r) continue;
    if (r.action === 'EXCLUDE') {
      if (i.suggestion?.scope === 'CUSTOMER' && i.suggestion.cid) excludedCids.add(i.suggestion.cid);
      else if (i.sheet && i.rowNumber) excludedRows.add(`${i.sheet}|${i.rowNumber}`);
    }
    if (r.action === 'ACCEPT' && i.code === 'CONFLICTING_AADHAAR' && i.suggestion?.cid) noAadhaar.add(i.suggestion.cid);
    if (r.action === 'ACCEPT' && ALREADY_REGISTERED_CODES.has(i.code) && i.suggestion?.cid) {
      if (!duplicateOverride.has(i.suggestion.cid)) duplicateOverride.set(i.suggestion.cid, r.reason);
      const owners = acceptedOwners.get(i.suggestion.cid) ?? { AADHAAR: [], PAN: [] };
      if (i.suggestion.existingCid) owners[ALREADY_REGISTERED_KIND[i.code]!].push(i.suggestion.existingCid);
      acceptedOwners.set(i.suggestion.cid, owners);
    }
    if (r.action === 'MAP_ALIAS' && i.suggestion?.staffName) {
      const norm = i.suggestion.staffNameNormalised ?? normaliseName(i.suggestion.staffName);
      staffByNorm.set(norm, r.staffId);
      aliases.push({ alias: i.suggestion.staffName, aliasNormalised: norm, staffId: r.staffId });
    }
  }
  const staffId = (name: string | null) => (name ? staffByNorm.get(normaliseName(name)) ?? null : null);

  const customers = new Map<string, PlannedCustomer>();
  let excluded = 0;
  const sorted = [...input.rows].sort((a, b) => a.normalised.rowIndex - b.normalised.rowIndex);
  for (const row of sorted) {
    const n = row.normalised;
    if (excludedRows.has(`${row.sheet}|${row.rowNumber}`) || (n.cid && excludedCids.has(n.cid))) {
      excluded++;
      continue;
    }
    if (!n.cid) throw new UnimportableRowError(row.sheet, row.rowNumber, 'no CID');
    if (!n.subHead) throw new UnimportableRowError(row.sheet, row.rowNumber, 'no loan number');
    if (!n.concernCode) throw new UnimportableRowError(row.sheet, row.rowNumber, 'no concern');
    if (!n.loanType) throw new UnimportableRowError(row.sheet, row.rowNumber, 'no loan type');
    if (n.pendingPrincipalPaise === null) throw new UnimportableRowError(row.sheet, row.rowNumber, 'no pending principal');
    if (!n.asOfDate) throw new UnimportableRowError(row.sheet, row.rowNumber, 'no as-of date');
    let c = customers.get(n.cid);
    if (!c) {
      c = {
        cid: n.cid, legacySno: n.sno, branchCode: n.branchCode, fullName: '', nickname: null, aadhaarName: null, dob: null, address: '',
        phones: [], aadhaar: null, aadhaarLast4: null, pan: null, duplicateOverrideReason: duplicateOverride.get(n.cid) ?? null,
        acceptedOwners: acceptedOwners.get(n.cid) ?? { AADHAAR: [], PAN: [] },
        firstSheet: row.sheet, firstRow: row.rowNumber, loans: [],
      };
      customers.set(n.cid, c);
    }
    if (!c.fullName && n.customerName) c.fullName = n.customerName;
    c.nickname ??= n.nickname;
    c.aadhaarName ??= n.aadhaarName;
    c.dob ??= n.dob;
    if (!c.address && n.address) c.address = n.address;
    for (const p of n.phones) if (!c.phones.includes(p) && c.phones.length < maxPhones) c.phones.push(p);
    if (!c.aadhaar && n.aadhaarEnc && !noAadhaar.has(n.cid)) {
      c.aadhaar = { enc: n.aadhaarEnc, rowIndex: n.rowIndex };
      c.aadhaarLast4 = n.aadhaarLast4;
    }
    if (!c.aadhaarLast4 && n.aadhaarLast4 && !n.aadhaarEnc) c.aadhaarLast4 = n.aadhaarLast4;
    if (!c.pan && n.panEnc) c.pan = { enc: n.panEnc, rowIndex: n.rowIndex };
    const pendingPrincipal = BigInt(n.pendingPrincipalPaise);
    c.loans.push({
      rowId: row.id, sheet: row.sheet, rowNumber: row.rowNumber, cid: n.cid, concernCode: n.concernCode, type: n.loanType, subHead: n.subHead,
      legacySno: n.sno, principalPaise: big(n.principalPaise) ?? pendingPrincipal, pendingPrincipalPaise: pendingPrincipal,
      pendingInterestPaise: big(n.pendingInterestPaise) ?? 0n, roiBps: n.roiBps, loanDate: n.loanDate, billDate: n.billDate,
      vehicleNo: n.vehicleNo, vehicleName: n.vehicleName, followByStaffId: staffId(n.followByName), supportStaffId: staffId(n.supportName),
      asOfDate: n.asOfDate, monthsDue: n.monthsDue, lastPaidDate: n.lastPaidDate, lastPaidPaise: big(n.lastPaidPaise),
      legacyTerms: {
        sheet: row.sheet, row: row.rowNumber, subHeadAsWritten: n.subHeadAsWritten, interestOrEmiPaise: n.interestOrEmiPaise,
        closingPaise: n.closingPaise, dueNowPaise: n.dueNowPaise, ltv: n.ltv, remarks: n.remarks,
        followByAsWritten: n.followByName, supportAsWritten: n.supportName,
      },
    });
  }
  for (const c of customers.values()) {
    if (!c.fullName) throw new UnimportableRowError(c.firstSheet, c.firstRow, `${c.cid} has no name`);
  }
  return { customers: [...customers.values()], aliases, excludedRows: excluded };
}
