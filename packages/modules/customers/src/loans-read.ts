// Owner: T4 (Customer 360). Loans are written only by the importer (T5) in Stage 2.
import { alias, and, complaints, concerns, count, customers, eq, inArray, loans, staff, type DbOrTx } from '@mmgc/db';
import { LOAN_TYPES, type RiskFlag } from '@mmgc/domain';
import { can, type Actor } from '@mmgc/platform';
import { getCustomerRef } from './access';
import { deriveLoanBalances, interestDueOf } from './loan-balances';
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
      legacyTerms: loans.legacyTerms,
    })
    .from(loans)
    .innerJoin(concerns, eq(concerns.id, loans.concernId))
    .leftJoin(followBy, eq(followBy.id, loans.followByStaffId))
    .leftJoin(support, eq(support.id, loans.supportStaffId))
    .where(eq(loans.customerId, customerId));
  if (rows.length === 0) return [];
  const balances = await deriveLoanBalances(db, rows.map((r) => r.id));
  return rows
    .map((r) => {
      const d = balances.get(r.id)!;
      return {
        ...r, legacyTerms: (r.legacyTerms ?? null) as Record<string, unknown> | null, balance: d.balance, balanceUnreadable: d.unreadable,
        balanceKind: d.result.kind, balancePending: d.result.kind === 'IMPORTED' ? d.result.pending : null,
      };
    })
    .sort((a, b) => typeOrder(a.type) - typeOrder(b.type) || subHeadCompare(a.subHead, b.subHead));
}

/** A customer's loans with balances from the one derivation (loan-balances.ts). loans.view, branch-scoped via the customer. */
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
      // Interest due includes penal; an unreadable loan is zero here (flagged on screen).
      interestDuePaise: of.reduce((s, l) => s + interestDueOf(l.balance), 0n),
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

export interface CustomerOverviewOptions {
  /**
   * Missing registration documents come from the documents module (`@mmgc/kyc` missingRegistrationDocuments: the
   * same rule as the documents tab). kyc depends on this package, so the caller passes it in; without it the list
   * is empty. Called only after the customer is found in the actor's scope.
   */
  missingDocuments?: (customerId: string) => Promise<string[]>;
}

/** 360 overview card. customers.view. */
export async function getCustomerOverview(
  db: DbOrTx, actor: Actor, customerId: string, opts: CustomerOverviewOptions = {},
): Promise<CustomerOverview> {
  const ref = await getCustomerRef(db, actor, customerId, 'customers.view');
  // Loan figures need loans.view as well (today the same roles; kept separate in case the matrix diverges).
  const seesLoans = can(actor, 'loans.view', { branchId: ref.branchId });
  const [loanRows, [cust], [openC], missingDocuments] = await Promise.all([
    seesLoans ? loansFor(db, ref.id) : Promise.resolve([] as CustomerLoanRow[]),
    db.select({ riskFlags: customers.riskFlags }).from(customers).where(eq(customers.id, ref.id)),
    db.select({ n: count() }).from(complaints).where(and(eq(complaints.customerId, ref.id), inArray(complaints.status, ['OPEN', 'IN_PROGRESS']))),
    opts.missingDocuments ? opts.missingDocuments(ref.id) : Promise.resolve([] as string[]),
  ]);
  return {
    outstandingPaise: loanRows.reduce((s, l) => s + l.balance.principalPaise, 0n),
    interestDuePaise: loanRows.reduce((s, l) => s + interestDueOf(l.balance), 0n),
    worstLtvBps: null,
    riskFlags: (cust?.riskFlags ?? []) as RiskFlag[],
    missingDocuments,
    openLoans: loanRows.filter((l) => l.status !== 'CLOSED').length,
    openComplaints: openC?.n ?? 0,
    unreadableLoans: loanRows.filter((l) => l.balanceUnreadable).length,
  };
}
