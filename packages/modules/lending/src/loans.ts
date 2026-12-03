// Owner: 3a track F (loan page). Replace the bodies, keep the signatures.
import {
  and, asc, concerns, count, customers, desc, documentTemplateVersions, documents, eq, generatedDocuments, goldLots, ilike, inArray,
  isNull, jewels, loanEvents, loanGoldRates, loans, or, requests, schemes, sql, staff, branches, type DbOrTx,
} from '@mmgc/db';
import { deriveLoanBalances } from '@mmgc/customers';
import {
  LoanEventError, SchemeConfigError, isUuid, normaliseName, openingBalanceOf, todayIST,
  type Accrual, type LoanBalance, type LoanEventKind, type LoanStatus, type PurityTestMethod, type SchemeConfigV2Field,
  type StoredSchemeConfig, type TemplateKind,
} from '@mmgc/domain';
import { NotFoundError, assertCan, branchScope, type Actor } from '@mmgc/platform';
import { normaliseCidInput } from './gold-loan';
import { getSchemeVersionConfig } from './schemes';
import type { LoanDetail, LoanListRow } from './types-3a';

export type LoanSortId = 'loanDate' | 'subHead';
export interface LoanListQuery {
  q?: string;
  status?: 'OPEN' | 'REVIEW' | 'CLOSED';
  page?: number;
  pageSize?: number;
  sort?: { id: LoanSortId; desc: boolean };
}

export const LOAN_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;

/** LIKE pattern for "contains `s`", with the wildcards escaped. */
const containsPattern = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

const listColumns = {
  id: loans.id,
  subHead: loans.subHead,
  customerId: loans.customerId,
  customerCid: customers.cid,
  customerName: customers.fullName,
  concernCode: concerns.code,
  type: loans.type,
  status: loans.status,
  principalPaise: loans.principalPaise,
  loanDate: loans.loanDate,
  source: loans.source,
};

/** loans.view; server-paged (sort by loanDate/subHead), branch-scoped. Search text comes from a POST body. */
export async function listLoans(
  db: DbOrTx,
  actor: Actor,
  query: { q?: string; status?: 'OPEN' | 'REVIEW' | 'CLOSED'; page?: number; pageSize?: number; sort?: { id: 'loanDate' | 'subHead'; desc: boolean } },
): Promise<{ rows: LoanListRow[]; total: number; page: number; pageSize: number }> {
  assertCan(actor, 'loans.view');
  const scope = branchScope(actor, 'loans.view');
  const pageSize = Number.isSafeInteger(query.pageSize) && query.pageSize! >= 1 ? Math.min(query.pageSize!, MAX_PAGE_SIZE) : LOAN_PAGE_SIZE;
  const page = Number.isSafeInteger(query.page) && query.page! >= 1 ? query.page! : 1;

  const conds: Parameters<typeof and> = [scope ? eq(customers.branchId, scope) : undefined];
  if (query.status) conds.push(eq(loans.status, query.status));
  const text = (query.q ?? '').trim().slice(0, 100);
  if (text) {
    const name = normaliseName(text);
    const cid = normaliseCidInput(text);
    conds.push(or(
      cid ? eq(customers.cid, cid) : undefined,
      ilike(loans.subHead, containsPattern(text)),
      name ? ilike(customers.nameNormalised, containsPattern(name)) : undefined,
    ));
  }
  const where = and(...conds);

  const sort = query.sort ?? { id: 'loanDate', desc: true };
  const dir = sort.desc ? sql`desc` : sql`asc`;
  const orderBy = sort.id === 'subHead'
    ? [sql`${loans.subHead} ${dir}`, asc(loans.id)]
    : [sql`${loans.loanDate} ${dir} nulls last`, sql`${loans.subHead} ${dir}`, asc(loans.id)];

  const from = () => db.select(listColumns).from(loans)
    .innerJoin(customers, eq(customers.id, loans.customerId))
    .innerJoin(concerns, eq(concerns.id, loans.concernId));
  const [rows, [{ n } = { n: 0 }]] = await Promise.all([
    from().where(where).orderBy(...orderBy).limit(pageSize).offset((page - 1) * pageSize),
    db.select({ n: count() }).from(loans).innerJoin(customers, eq(customers.id, loans.customerId)).where(where),
  ]);
  return { rows, total: Number(n), page, pageSize };
}

interface LoadedLoan {
  detail: Omit<LoanDetail, 'balance'>;
  stored: StoredSchemeConfig | null;
  /** The pinned scheme version's stored config could not be read at all (getLoanDetail throws; the page reports it). */
  schemeUnreadable: boolean;
  roiBpsPerMonth: number | null;
  legacyTerms: unknown;
  branchName: string;
}

async function loadLoan(db: DbOrTx, actor: Actor, loanId: string, opts: { tolerant?: boolean } = {}): Promise<LoadedLoan> {
  assertCan(actor, 'loans.view');
  if (!isUuid(loanId)) throw new NotFoundError('This loan was not found.');
  const scope = branchScope(actor, 'loans.view');
  const [row] = await db
    .select({
      ...listColumns,
      branchId: customers.branchId,
      branchName: branches.name,
      schemeId: loans.schemeId,
      schemeVersion: loans.schemeVersion,
      appraisalId: loans.appraisalId,
      goldLotId: loans.goldLotId,
      agreementTemplateId: loans.agreementTemplateId,
      roiBpsPerMonth: loans.roiBpsPerMonth,
      legacyTerms: loans.legacyTerms,
    })
    .from(loans)
    .innerJoin(customers, eq(customers.id, loans.customerId))
    .innerJoin(branches, eq(branches.id, customers.branchId))
    .innerJoin(concerns, eq(concerns.id, loans.concernId))
    .where(and(eq(loans.id, loanId), scope ? eq(customers.branchId, scope) : undefined));
  if (!row) throw new NotFoundError('This loan was not found.');

  const [schemeRow, lot, rates, template, docs] = await Promise.all([
    row.schemeId && row.schemeVersion !== null
      ? db.select({ id: schemes.id, code: schemes.code, name: schemes.name }).from(schemes).where(eq(schemes.id, row.schemeId)).then((r) => r[0] ?? null)
      : null,
    row.goldLotId
      ? db.select({
        id: goldLots.id, lotNo: goldLots.lotNo, status: goldLots.status, location: goldLots.location, referenceNetMg: goldLots.referenceNetMg,
        frozen: goldLots.frozen,
      }).from(goldLots).where(eq(goldLots.id, row.goldLotId)).then((r) => r[0] ?? null)
      : null,
    db.select({ purity: loanGoldRates.purity, goldRateId: loanGoldRates.goldRateId }).from(loanGoldRates)
      .where(eq(loanGoldRates.loanId, row.id)).orderBy(desc(loanGoldRates.purity)),
    row.agreementTemplateId
      ? db.select({ id: documentTemplateVersions.id, version: documentTemplateVersions.version, isDraft: documentTemplateVersions.isDraft })
        .from(documentTemplateVersions).where(eq(documentTemplateVersions.id, row.agreementTemplateId)).then((r) => r[0] ?? null)
      : null,
    db.select({ id: documents.id, type: documents.type, uploadedAt: documents.uploadedAt }).from(documents)
      .where(and(eq(documents.loanId, row.id), isNull(documents.supersededAt))).orderBy(asc(documents.uploadedAt), asc(documents.id)),
  ]);

  let stored: StoredSchemeConfig | null = null;
  let schemeUnreadable = false;
  if (schemeRow) {
    try {
      // Track A's reader (integration): the one way a pinned scheme version's rules are read.
      stored = await getSchemeVersionConfig(db, row.schemeId!, row.schemeVersion!);
    } catch (e) {
      if (!(opts.tolerant && e instanceof SchemeConfigError)) throw e;
      schemeUnreadable = true;
    }
  }
  return {
    detail: {
      id: row.id, subHead: row.subHead, customerId: row.customerId, customerCid: row.customerCid, customerName: row.customerName,
      concernCode: row.concernCode, type: row.type, status: row.status, principalPaise: row.principalPaise, loanDate: row.loanDate,
      source: row.source, branchId: row.branchId,
      scheme: schemeRow && stored ? { id: schemeRow.id, code: schemeRow.code, name: schemeRow.name, version: row.schemeVersion!, config: stored.config } : null,
      appraisalId: row.appraisalId,
      goldLot: lot,
      goldRateIds: rates.map((r) => r.goldRateId),
      agreementTemplate: template,
      documents: docs,
    },
    stored,
    schemeUnreadable,
    roiBpsPerMonth: row.roiBpsPerMonth,
    legacyTerms: row.legacyTerms,
    branchName: row.branchName,
  };
}

async function loanEventsOf(db: DbOrTx, loanId: string) {
  return db
    .select({
      id: loanEvents.id, seq: loanEvents.seq, kind: loanEvents.kind, eventDate: loanEvents.eventDate, principalPaise: loanEvents.principalPaise,
      interestPaise: loanEvents.interestPaise, payload: loanEvents.payload, createdAt: loanEvents.createdAt, createdByName: staff.name,
    })
    .from(loanEvents)
    .leftJoin(staff, eq(staff.id, loanEvents.createdBy))
    .where(eq(loanEvents.loanId, loanId))
    .orderBy(asc(loanEvents.seq));
}

const toBalance = (a: Accrual): NonNullable<LoanDetail['balance']> => ({
  principalPaise: a.principalPaise, interestPaise: a.interestPaise, penalPaise: a.penalPaise, totalPaise: a.totalPaise, asOf: a.asOf,
});

/**
 * loans.view, branch-scoped through the customer; balance as of today from the one derivation (I3: @mmgc/customers
 * deriveLoanBalances → @mmgc/domain loanBalance). Null for an imported loan still on its sheet figures (no scheme or
 * no opening anchor yet) and a loan with no events; strict otherwise (an unreadable balance throws — the page is tolerant).
 */
export async function getLoanDetail(db: DbOrTx, actor: Actor, loanId: string): Promise<LoanDetail> {
  const loaded = await loadLoan(db, actor, loanId);
  const d = (await deriveLoanBalances(db, [loaded.detail.id]))!.get(loaded.detail.id)!;
  if (d.result.kind === 'UNREADABLE') {
    if (d.result.problem === 'EVENTS') throw new LoanEventError('This loan’s events cannot be turned into a balance yet.');
    if (d.result.problem === 'NOT_BOOKABLE') throw new SchemeConfigError('This loan’s scheme version is not bookable.');
    throw d.result.error ?? new Error('The balance could not be worked out.');
  }
  return { ...loaded.detail, balance: d.result.kind === 'ACCRUED' ? toBalance(d.result.accrual) : null };
}

// ---------- The loan page (/loans/[id]) ----------

export interface LoanEventRow {
  seq: number;
  kind: LoanEventKind;
  eventDate: string;
  principalPaise: bigint;
  interestPaise: bigint;
  createdAt: Date;
  createdByName: string | null;
}

export interface LoanJewelRow {
  id: string;
  lineNo: number;
  description: string;
  category: string;
  grossMg: number;
  stoneMg: number;
  netMg: number;
  purityPpt: number;
  testedPurityPpt: number;
  declaredPurityPpt: number | null;
  testMethod: PurityTestMethod;
  huid: string | null;
  photoCount: number;
  releasedAt: Date | null;
}

export interface LoanGeneratedDocument {
  documentId: string;
  kind: TemplateKind;
  isDraft: boolean;
  generatedAt: Date;
}

/**
 * Why the amount due could not be worked out: NOT_BOOKABLE = the pinned scheme version has rules an MD has not chosen
 * (or cannot be read); SCHEME_NOT_ASSIGNED = an imported loan with no scheme yet; IMPORT_ANCHOR = an imported loan whose
 * opening anchor is not chosen yet; EVENTS = an event the interest engine cannot apply yet; UNAVAILABLE = anything else
 * (logged with a ref).
 */
export type AccrualProblem = 'NOT_BOOKABLE' | 'SCHEME_NOT_ASSIGNED' | 'IMPORT_ANCHOR' | 'EVENTS' | 'UNAVAILABLE';

export interface LoanPageData {
  /** `balance` is the accrual's (null when there is none). */
  loan: LoanDetail;
  branchName: string;
  /** As of today (null without a scheme or when it could not be worked out). */
  accrual: Accrual | null;
  accrualProblem: AccrualProblem | null;
  /** Correlation reference logged for UNAVAILABLE (quote it to IT); never the error text. */
  accrualRef: string | null;
  /** Rules an upgraded v1 scheme version had to assume (the loan page lists them). */
  schemeAssumed: SchemeConfigV2Field[];
  /** Imported loans: the opening balance from the sheet (as of the import), when it can be read. */
  importedBalance: { principalPaise: bigint; interestPaise: bigint; totalPaise: bigint; asOf: string | null } | null;
  /**
   * M2 I-2: an EMI loan's figures as of today (its schedule and payments — the same derivation as the counter): principal
   * still to repay, interest and charges due, what is due now and the total owed. Null for a gold loan.
   */
  emiBalance: { principalPaise: bigint; interestPaise: bigint; chargesPaise: bigint; dueNowPaise: bigint; totalPaise: bigint; asOf: string } | null;
  roiBpsPerMonth: number | null;
  events: LoanEventRow[];
  jewels: LoanJewelRow[];
  lotReferencePhotoCount: number;
  generated: LoanGeneratedDocument[];
  /** The request that booked the loan (GOLD_LOAN). */
  request: { id: string; ref: string } | null;
  /** Imported loans only (null for a native loan): what the import stored, read-only. */
  importedSheet: ImportedSheet | null;
}

export interface ImportedSheet {
  /** loans.legacy_terms exactly as the importer wrote it (sheet and row, values as written); null when absent. */
  terms: Record<string, unknown> | null;
  /**
   * The sheet's figures (pending principal / interest, as-of date, months due, last paid) from the OPENING_BALANCE event,
   * read by @mmgc/domain openingBalanceOf (the one reader); null when that event cannot be read.
   */
  opening: LoanBalance | null;
}

/** Pure: the imported-sheet view of a loan from its stored terms and events (null for a native loan). */
export function importedSheetOf(
  source: 'NATIVE' | 'IMPORT', legacyTerms: unknown, events: readonly { seq: number; kind: LoanEventKind; eventDate: string; principalPaise: bigint; interestPaise: bigint; payload: unknown }[],
): ImportedSheet | null {
  if (source !== 'IMPORT') return null;
  const terms = legacyTerms !== null && typeof legacyTerms === 'object' && !Array.isArray(legacyTerms) ? (legacyTerms as Record<string, unknown>) : null;
  const first = events.find((e) => e.kind === 'OPENING_BALANCE');
  let opening: LoanBalance | null = null;
  if (first) {
    try {
      opening = openingBalanceOf([first]);
    } catch (e) {
      if (!(e instanceof LoanEventError)) throw e;
    }
  }
  return { terms, opening };
}

/**
 * Everything the loan page shows, in one read (loans.view, branch-scoped). Unlike getLoanDetail, a balance that cannot
 * be worked out does not fail the page: the gold, documents and events still show, with the reason (accrualProblem).
 */
export async function getLoanPage(db: DbOrTx, actor: Actor, loanId: string, asOf: string = todayIST()): Promise<LoanPageData> {
  const loaded = await loadLoan(db, actor, loanId, { tolerant: true });
  const id = loaded.detail.id;
  const [events, jewelRows, lot, generated, [request]] = await Promise.all([
    loanEventsOf(db, id),
    loaded.detail.goldLot
      ? db.select({
        id: jewels.id, lineNo: jewels.lineNo, description: jewels.description, category: jewels.category, grossMg: jewels.grossMg,
        stoneMg: jewels.stoneMg, netMg: jewels.netMg, purityPpt: jewels.purityPpt, testedPurityPpt: jewels.testedPurityPpt,
        declaredPurityPpt: jewels.declaredPurityPpt, testMethod: jewels.testMethod, huid: jewels.huid, photoKeys: jewels.photoKeys,
        releasedAt: jewels.releasedAt,
      }).from(jewels).where(eq(jewels.goldLotId, loaded.detail.goldLot.id)).orderBy(asc(jewels.lineNo))
      : [],
    loaded.detail.goldLot
      ? db.select({ keys: goldLots.referencePhotoKeys }).from(goldLots).where(eq(goldLots.id, loaded.detail.goldLot.id)).then((r) => r[0] ?? null)
      : null,
    loaded.detail.documents.length > 0
      ? db.select({
        documentId: generatedDocuments.documentId, kind: generatedDocuments.kind, isDraft: generatedDocuments.isDraft, generatedAt: generatedDocuments.generatedAt,
      }).from(generatedDocuments).where(inArray(generatedDocuments.documentId, loaded.detail.documents.map((d) => d.id)))
      : [],
    db.select({ id: requests.id, ref: requests.ref }).from(requests).where(and(eq(requests.loanId, id), eq(requests.type, 'GOLD_LOAN'))).limit(1),
  ]);

  // I3: the one derivation (the same figures as the customers list and the Customer 360).
  const d = (await deriveLoanBalances(db, [id], asOf)).get(id)!;
  const r = d.result;
  const accrual: Accrual | null = r.kind === 'ACCRUED' ? r.accrual : null;
  const accrualRef: string | null = d.ref;
  let accrualProblem: AccrualProblem | null = null;
  if (r.kind === 'UNREADABLE') accrualProblem = r.problem;
  else if (r.kind === 'IMPORTED') accrualProblem = r.pending;
  let importedBalance: LoanPageData['importedBalance'] = null;
  if (r.kind === 'IMPORTED') {
    importedBalance = { principalPaise: r.balance.principalPaise, interestPaise: r.balance.interestPaise, totalPaise: r.balance.totalPaise, asOf: r.balance.asOf };
  }

  const emiBalance: LoanPageData['emiBalance'] = r.kind === 'EMI'
    ? {
      principalPaise: r.dues.principalOutstandingPaise, interestPaise: r.dues.interestDuePaise, chargesPaise: r.dues.feesPaise,
      dueNowPaise: r.dues.totalDuePaise, totalPaise: r.balance.totalPaise, asOf: r.dues.asOf,
    }
    : null;

  return {
    loan: { ...loaded.detail, balance: accrual ? toBalance(accrual) : null },
    branchName: loaded.branchName,
    accrual,
    accrualProblem,
    accrualRef,
    schemeAssumed: loaded.stored?.assumed ?? [],
    importedBalance,
    emiBalance,
    roiBpsPerMonth: loaded.roiBpsPerMonth,
    events: events.map(({ payload: _p, id: _id, ...e }) => e),
    jewels: jewelRows.map(({ photoKeys, ...j }) => ({ ...j, photoCount: photoKeys.length })),
    lotReferencePhotoCount: lot?.keys.length ?? 0,
    generated,
    request: request ?? null,
    importedSheet: importedSheetOf(loaded.detail.source, loaded.legacyTerms, events),
  };
}

// ---------- Photos of a loan (jewel photos, lot reference photos) ----------
// I-2: the loan's PDFs are downloaded only through the documents route (kyc getDocumentFile: its rules and its
// de-duplicated view audit). Photos of gold are not ID images: they are served without a per-view audit row.

export type LoanFileRef =
  | { kind: 'jewelPhoto'; jewelId: string; index: number }
  | { kind: 'lotPhoto'; index: number };

const PHOTO_MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
/** The extension of the key's last path segment ('' when it has none). */
const keyExt = (key: string): string => {
  const last = key.slice(key.lastIndexOf('/') + 1);
  const dot = last.lastIndexOf('.');
  return dot > 0 && /^[a-z0-9]{1,5}$/i.test(last.slice(dot + 1)) ? last.slice(dot + 1).toLowerCase() : '';
};
/** A stored photo's type, from its key (keys are written with the sniffed type's extension). */
export const photoMimeOfKey = (key: string): string => PHOTO_MIME[keyExt(key)] ?? 'application/octet-stream';
const withExt = (name: string, ext: string) => (ext ? `${name}.${ext}` : name);
const notFound = () => new NotFoundError('This file was not found.');

/**
 * Where a photo of a loan is (loans.view, branch-scoped through the loan's customer): a photo of a jewel in the loan's
 * gold lot, or a reference photo of the lot. `index` is 1-based. NotFound for anything else, so a photo of another loan
 * can never be fetched through this one. A cheap scope check (one query; no scheme, events or balance), so a loan whose
 * scheme cannot be read still shows its photos. No audit row (I-2: not an ID image).
 */
export async function getLoanFile(db: DbOrTx, actor: Actor, loanId: string, ref: LoanFileRef): Promise<{ s3Key: string; mime: string; fileName: string }> {
  assertCan(actor, 'loans.view');
  if (!isUuid(loanId) || !Number.isSafeInteger(ref.index) || ref.index < 1) throw notFound();
  const scope = branchScope(actor, 'loans.view');
  const [loan] = await db
    .select({ subHead: loans.subHead, lotId: goldLots.id, lotNo: goldLots.lotNo, lotKeys: goldLots.referencePhotoKeys })
    .from(loans)
    .innerJoin(customers, eq(customers.id, loans.customerId))
    .innerJoin(goldLots, eq(goldLots.id, loans.goldLotId))
    .where(and(eq(loans.id, loanId), scope ? eq(customers.branchId, scope) : undefined));
  if (!loan) throw notFound();
  const base = loan.subHead.replace(/[^A-Za-z0-9-]+/g, '_');
  let keys: string[];
  let name: string;
  if (ref.kind === 'jewelPhoto') {
    if (!isUuid(ref.jewelId)) throw notFound();
    const [j] = await db.select({ keys: jewels.photoKeys, lineNo: jewels.lineNo }).from(jewels)
      .where(and(eq(jewels.id, ref.jewelId), eq(jewels.goldLotId, loan.lotId)));
    if (!j) throw notFound();
    keys = j.keys;
    name = `${base}-jewel-${j.lineNo}-${ref.index}`;
  } else if (ref.kind === 'lotPhoto') {
    keys = loan.lotKeys;
    name = `${base}-${loan.lotNo}-${ref.index}`;
  } else {
    throw notFound();
  }
  const key = keys[ref.index - 1];
  if (!key) throw notFound();
  return { s3Key: key, mime: photoMimeOfKey(key), fileName: withExt(name, keyExt(key)) };
}

/** Status values the list filter offers (LOAN_STATUSES). */
export const LOAN_LIST_STATUSES: readonly LoanStatus[] = ['OPEN', 'REVIEW', 'CLOSED'];
