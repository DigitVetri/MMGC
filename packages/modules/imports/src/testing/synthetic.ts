/**
 * Synthetic MMGC-style MASTER sheets (made-up people, numbers and amounts — no real data).
 * Layout follows the MASTER tab described in the spec: one row per loan, a subtotal row after each customer.
 */
import { fakeAadhaar, type SheetValue } from './sheets';

export const MASTER_HEADERS = [
  'S.No', 'CID', 'Full name', 'Nick name', 'Aadhaar', 'Contact', 'Type', 'Sub head (loan no + vehicle no)', 'Principal', 'Int/EMI',
  'ROI', 'Loan date', 'Bill date', 'Pending principal', 'Pending int', 'Months', 'Closing', 'Due now', 'DIFF/LTV',
  'Last paid date', 'Last paid amt', 'Follow by', 'Support by',
] as const;
export type MasterHeader = (typeof MASTER_HEADERS)[number];

export interface FakeLoan {
  type?: SheetValue;
  subHead: SheetValue;
  principal?: SheetValue;
  intEmi?: SheetValue;
  roi?: SheetValue;
  loanDate?: SheetValue;
  billDate?: SheetValue;
  /** Rupees (number) or any text. */
  pendingPrincipal?: SheetValue;
  pendingInt?: SheetValue;
  months?: SheetValue;
  lastPaidDate?: SheetValue;
  lastPaidAmt?: SheetValue;
  followBy?: SheetValue;
  support?: SheetValue;
  /** Overrides for this row only. */
  cid?: SheetValue;
  name?: SheetValue;
  contact?: SheetValue;
  aadhaar?: SheetValue;
}

export interface FakeCustomer {
  cid: string;
  name: string;
  nick?: string;
  aadhaar?: string;
  contact?: string;
  loans: FakeLoan[];
  /** Subtotal row values; default = the exact sums. `false` = no subtotal row. */
  subtotal?: false | { pendingPrincipal?: number; pendingInt?: number; label?: string };
}

const num = (v: SheetValue): number => (typeof v === 'number' ? v : 0);
/** Sum of rupee amounts kept exact to the paisa (no float drift in fixtures). */
const sumRupees = (vals: SheetValue[]) => vals.reduce<number>((a, v) => Math.round((a + num(v)) * 100) / 100, 0);

export function masterRows(customers: FakeCustomer[], opts: { grandTotal?: boolean } = {}): SheetValue[][] {
  const rows: SheetValue[][] = [[...MASTER_HEADERS]];
  let sno = 0;
  for (const c of customers) {
    for (const l of c.loans) {
      sno++;
      const pp = 'pendingPrincipal' in l ? l.pendingPrincipal : 0;
      const pi = 'pendingInt' in l ? l.pendingInt : 0;
      rows.push([
        sno, l.cid !== undefined ? l.cid : c.cid, l.name !== undefined ? l.name : c.name, c.nick ?? null, l.aadhaar !== undefined ? l.aadhaar : c.aadhaar ?? null,
        l.contact !== undefined ? l.contact : c.contact ?? null, l.type ?? 'GOLD', l.subHead, 'principal' in l ? l.principal : pp, l.intEmi ?? null, l.roi ?? 2,
        l.loanDate ?? '12-01-2024', l.billDate ?? '12-02-2024', pp, pi, l.months ?? 1, sumRupees([pp, pi]), sumRupees([pi]), null,
        l.lastPaidDate ?? '01-11-2026', l.lastPaidAmt ?? 1000, l.followBy ?? 'DHEEPAK', l.support ?? null,
      ]);
    }
    if (c.subtotal !== false) {
      const st = c.subtotal ?? {};
      const pp = st.pendingPrincipal ?? sumRupees(c.loans.map((l) => l.pendingPrincipal ?? 0));
      const pi = st.pendingInt ?? sumRupees(c.loans.map((l) => l.pendingInt ?? 0));
      const r: SheetValue[] = new Array(MASTER_HEADERS.length).fill(null);
      r[2] = st.label ?? 'Total';
      r[13] = pp;
      r[14] = pi;
      rows.push(r);
    }
  }
  if (opts.grandTotal) {
    const r: SheetValue[] = new Array(MASTER_HEADERS.length).fill(null);
    r[2] = 'Grand Total';
    r[13] = sumRupees(customers.flatMap((c) => c.loans.map((l) => l.pendingPrincipal ?? 0)));
    r[14] = sumRupees(customers.flatMap((c) => c.loans.map((l) => l.pendingInt ?? 0)));
    rows.push(r);
  }
  return rows;
}

/** A clean sheet: n customers, 1–3 loans each, a subtotal row after each, everything valid. */
export function cleanCustomers(n: number, opts: { firstCid?: number; withAadhaar?: boolean } = {}): FakeCustomer[] {
  const first = opts.firstCid ?? 1;
  const concerns = ['GRC', 'AP', 'MAX'];
  return Array.from({ length: n }, (_, i) => {
    const id = first + i;
    const loans: FakeLoan[] = Array.from({ length: (i % 3) + 1 }, (_, j) => ({
      type: j === 2 ? 'UNSECURED' : 'GOLD',
      subHead: `${concerns[(i + j) % 3]} ${1000 + id * 10 + j}`,
      principal: 50_000 + id * 100 + j,
      pendingPrincipal: 40_000 + id * 10 + j + 0.5,
      pendingInt: 1_200 + j + 0.25,
    }));
    return {
      cid: `CID${String(id).padStart(4, '0')}`,
      name: `Test Customer ${id}`,
      contact: `9${String(800_000_000 + id).padStart(9, '0')}`,
      aadhaar: opts.withAadhaar === false ? undefined : fakeAadhaar(id),
      loans,
    };
  });
}

/** Sum in paise of pending principal + interest the fixtures above put on the sheet for one customer. */
export function expectedPaise(c: FakeCustomer): bigint {
  return c.loans.reduce((a, l) => a + BigInt(Math.round(num(l.pendingPrincipal ?? 0) * 100)) + BigInt(Math.round(num(l.pendingInt ?? 0) * 100)), 0n);
}
