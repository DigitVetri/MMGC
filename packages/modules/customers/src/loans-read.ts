// Owner: T4 (Customer 360). Loans are written only by the importer (T5) in Stage 2.
import {
  alias, and, complaints, concerns, count, customerChecklistItems, customers, documents, eq, inArray, isNull, loanEvents, loans, ne,
  staff, type DbOrTx,
} from '@mmgc/db';
import { LOAN_TYPES, LoanEventError, deriveLoanBalance, type LoanEventLike, type RiskFlag } from '@mmgc/domain';
import { can, getSetting, type Actor } from '@mmgc/platform';
import { getCustomerRef } from './access';
import type { CustomerLoanRow, CustomerOverview, LoanTypeSplitRow } from './types';

const followBy = alias(staff, 'follow_by');
const support = alias(staff, 'support');

const typeOrder = (t: string) => LOAN_TYPES.indexOf(t as (typeof LOAN_TYPES)[number]);
const subHeadCompare = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });

/** Loans + balances for one customer id (already scope-checked by the caller). */
async function loansFor(db: DbOrTx, customerId: string): Promise<CustomerLoanRow[]> {
  const rows = await db
    .select({
      id: loans.id, legacySno: loans.legacySno, concernCode: concerns.code, type: loans.type, subHead: loans.subHead, status: loans.status,
      source: loans.source, principalPaise: loans.principalPaise, roiBpsPerMonth: loans.roiBpsPerMonth, loanDate: loans.loanDate,
      vehicleNo: loans.vehicleNo, vehicleName: loans.vehicleName, followByName: followBy.name, supportName: support.name,
    })
    .from(loans)
    .innerJoin(concerns, eq(concerns.id, loans.concernId))
    .leftJoin(followBy, eq(followBy.id, loans.followByStaffId))
    .leftJoin(support, eq(support.id, loans.supportStaffId))
    .where(eq(loans.customerId, customerId));
  if (rows.length === 0) return [];
  const events = await db
    .select({
      loanId: loanEvents.loanId, seq: loanEvents.seq, kind: loanEvents.kind, eventDate: loanEvents.eventDate,
      principalPaise: loanEvents.principalPaise, interestPaise: loanEvents.interestPaise, payload: loanEvents.payload,
    })
    .from(loanEvents)
    .where(inArray(loanEvents.loanId, rows.map((r) => r.id)));
  const byLoan = new Map<string, LoanEventLike[]>();
  for (const e of events) {
    const list = byLoan.get(e.loanId) ?? [];
    list.push(e);
    byLoan.set(e.loanId, list);
  }
  return rows
    .map((r) => {
      try {
        return { ...r, balance: deriveLoanBalance(byLoan.get(r.id) ?? []), balanceUnreadable: false };
      } catch (e) {
        // One unreadable loan (e.g. a Stage 3 event kind before that code lands) must not take the whole 360 down.
        if (!(e instanceof LoanEventError)) throw e;
        return { ...r, balance: deriveLoanBalance([]), balanceUnreadable: true };
      }
    })
    .sort((a, b) => typeOrder(a.type) - typeOrder(b.type) || subHeadCompare(a.subHead, b.subHead));
}

/** A customer's loans with balances from deriveLoanBalance(loan_events). loans.view, branch-scoped via the customer. */
export async function listCustomerLoans(db: DbOrTx, actor: Actor, customerId: string): Promise<CustomerLoanRow[]> {
  const ref = await getCustomerRef(db, actor, customerId, 'loans.view');
  return loansFor(db, ref.id);
}

/** F3 type split: every LOAN_TYPES entry, zero rows included, in GOLD/UNSECURED/BIKE/CAR order. Pure. */
export function loanTypeSplit(loanRows: readonly CustomerLoanRow[]): LoanTypeSplitRow[] {
  return LOAN_TYPES.map((type) => {
    const of = loanRows.filter((l) => l.type === type);
    return {
      type,
      count: of.length,
      principalPaise: of.reduce((s, l) => s + l.principalPaise, 0n),
      outstandingPaise: of.reduce((s, l) => s + l.balance.principalPaise, 0n),
      interestDuePaise: of.reduce((s, l) => s + l.balance.interestPaise, 0n),
    };
  });
}

/** Totals row for the F3 table. Pure. */
export function sumLoanTypeSplit(split: readonly LoanTypeSplitRow[]): Omit<LoanTypeSplitRow, 'type'> {
  return split.reduce(
    (s, r) => ({
      count: s.count + r.count,
      principalPaise: s.principalPaise + r.principalPaise,
      outstandingPaise: s.outstandingPaise + r.outstandingPaise,
      interestDuePaise: s.interestDuePaise + r.interestDuePaise,
    }),
    { count: 0, principalPaise: 0n, outstandingPaise: 0n, interestDuePaise: 0n },
  );
}

/**
 * Labels of required REGISTRATION checklist items that are not satisfied. An item is satisfied when it is marked
 * WITH_US, or when a current, not-rejected customer document of its type exists (T3 keeps both in step).
 */
async function missingRegistrationDocuments(db: DbOrTx, customerId: string): Promise<string[]> {
  const templates = await getSetting(db, 'documents.checklists');
  const reg = templates.find((c) => c.requestType === 'REGISTRATION');
  if (!reg) return [];
  const [marks, docs] = await Promise.all([
    db
      .select({ itemCode: customerChecklistItems.itemCode, status: customerChecklistItems.status })
      .from(customerChecklistItems)
      .where(and(eq(customerChecklistItems.customerId, customerId), eq(customerChecklistItems.requestType, 'REGISTRATION'), isNull(customerChecklistItems.loanId))),
    db
      .select({ type: documents.type })
      .from(documents)
      .where(and(eq(documents.customerId, customerId), isNull(documents.supersededAt), isNull(documents.loanId), ne(documents.verificationStatus, 'REJECTED'))),
  ]);
  const withUs = new Set(marks.filter((m) => m.status === 'WITH_US').map((m) => m.itemCode));
  const haveTypes = new Set<string>(docs.map((d) => d.type));
  return reg.items
    .filter((i) => i.required && !withUs.has(i.code) && !(i.documentType && haveTypes.has(i.documentType)))
    .map((i) => i.label);
}

/** 360 overview card. customers.view. */
export async function getCustomerOverview(db: DbOrTx, actor: Actor, customerId: string): Promise<CustomerOverview> {
  const ref = await getCustomerRef(db, actor, customerId, 'customers.view');
  // Loan figures need loans.view as well (today the same roles; kept separate in case the matrix diverges).
  const seesLoans = can(actor, 'loans.view', { branchId: ref.branchId });
  const [loanRows, [cust], [openC], missingDocuments] = await Promise.all([
    seesLoans ? loansFor(db, ref.id) : Promise.resolve([] as CustomerLoanRow[]),
    db.select({ riskFlags: customers.riskFlags }).from(customers).where(eq(customers.id, ref.id)),
    db.select({ n: count() }).from(complaints).where(and(eq(complaints.customerId, ref.id), inArray(complaints.status, ['OPEN', 'IN_PROGRESS']))),
    missingRegistrationDocuments(db, ref.id),
  ]);
  return {
    outstandingPaise: loanRows.reduce((s, l) => s + l.balance.principalPaise, 0n),
    interestDuePaise: loanRows.reduce((s, l) => s + l.balance.interestPaise, 0n),
    worstLtvBps: null,
    riskFlags: (cust?.riskFlags ?? []) as RiskFlag[],
    missingDocuments,
    openLoans: loanRows.filter((l) => l.status !== 'CLOSED').length,
    openComplaints: openC?.n ?? 0,
    unreadableLoans: loanRows.filter((l) => l.balanceUnreadable).length,
  };
}
