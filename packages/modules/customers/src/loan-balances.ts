// I3: the one place loan balances are read from the database — the customers list (T2), the Customer 360 (T4), the
// loans export and the loan page (3a track F) all call it; each loan goes through @mmgc/domain loanBalance (native:
// accrue with the pinned scheme; imported: the sheet's figures until a scheme and the MD's opening anchor are set).
// A loan whose balance cannot be worked out is flagged unreadable and left out of totals — never added as ₹0 silently.
import { randomBytes } from 'node:crypto';
import { and, asc, desc, emiInstalments, emiSchedules, eq, inArray, loanEvents, loans, or, schemeVersions, type DbOrTx } from '@mmgc/db';
import {
  EmiRuleRequiredError, SchemeConfigError, emiLoanBalance, emiLoanInputs, loanBalance, parseStoredLoanSchemeConfig, parseStoredSchemeConfig, todayIST,
  type LoanBalance, type LoanBalanceResult, type LoanEventLike, type LoanType, type StoredSchemeConfig,
} from '@mmgc/domain';

export interface DerivedLoanBalance {
  /** The figures to show: zero when unreadable (then `unreadable` is true and totals leave the loan out). */
  balance: LoanBalance;
  unreadable: boolean;
  result: LoanBalanceResult;
  /** Log reference for an UNAVAILABLE failure (quote to IT); the error text is never logged or shown. */
  ref: string | null;
}

const ZERO: LoanBalance = {
  principalPaise: 0n, interestPaise: 0n, penalPaise: 0n, totalPaise: 0n, asOf: null, monthsDue: null, lastPaidDate: null, lastPaidPaise: null,
};

/** Balances per loan id as of `asOf` (default today, IST). Every id gets an entry. Not scope-checked: callers are. */
export async function deriveLoanBalances(
  db: DbOrTx, loanIds: readonly string[], asOf: string = todayIST(),
): Promise<Map<string, DerivedLoanBalance>> {
  const out = new Map<string, DerivedLoanBalance>();
  if (loanIds.length === 0) return out;
  const ids = [...new Set(loanIds)];
  // One query at a time: callers may pass a transaction (one connection), where pg 8 warns about and pg 9 refuses
  // queries in flight together (Stage 4 integration; D's insurance check runs this inside C's / A's receipt transaction).
  const loanRows = await db.select({
    id: loans.id, type: loans.type, source: loans.source, loanDate: loans.loanDate, openingAnchor: loans.openingAnchor, schemeId: loans.schemeId,
    schemeVersion: loans.schemeVersion,
  }).from(loans).where(inArray(loans.id, ids));
  const events = await db.select({
    // id: a REVERSAL names the event it reverses (payload.reversesEventId), so the engine needs every event's id (3b).
    id: loanEvents.id, loanId: loanEvents.loanId, seq: loanEvents.seq, kind: loanEvents.kind, eventDate: loanEvents.eventDate,
    principalPaise: loanEvents.principalPaise, interestPaise: loanEvents.interestPaise, payload: loanEvents.payload,
  }).from(loanEvents).where(inArray(loanEvents.loanId, ids)).orderBy(asc(loanEvents.loanId), asc(loanEvents.seq));
  const pins = [...new Map(loanRows.filter((l) => l.schemeId && l.schemeVersion !== null)
    .map((l) => [`${l.schemeId}:${l.schemeVersion}`, { schemeId: l.schemeId!, version: l.schemeVersion! }])).values()];
  const configs = new Map<string, StoredSchemeConfig | 'UNREADABLE'>();
  const rawConfigs = new Map<string, unknown>();
  if (pins.length > 0) {
    const rows = await db.select({ schemeId: schemeVersions.schemeId, version: schemeVersions.version, config: schemeVersions.config })
      .from(schemeVersions)
      .where(or(...pins.map((p) => and(eq(schemeVersions.schemeId, p.schemeId), eq(schemeVersions.version, p.version)))));
    for (const r of rows) {
      rawConfigs.set(`${r.schemeId}:${r.version}`, r.config);
      try {
        configs.set(`${r.schemeId}:${r.version}`, parseStoredSchemeConfig(r.config));
      } catch (e) {
        if (!(e instanceof SchemeConfigError)) throw e;
        configs.set(`${r.schemeId}:${r.version}`, 'UNREADABLE');
      }
    }
  }
  // M2 I-2: an EMI loan (non-gold, booked with a schedule) is worked out from its schedule and payments (the domain's
  // emiLoanBalance — the same derivation as the counter and the loan page), never by the gold engine.
  const emiIds = loanRows.filter((l) => l.type !== 'GOLD').map((l) => l.id);
  const emiRows = new Map<string, { no: number; dueDate: string; principalPaise: bigint; interestPaise: bigint; emiPaise: bigint }[]>();
  if (emiIds.length > 0) {
    const versions = await db.select({ loanId: emiSchedules.loanId, version: emiSchedules.version }).from(emiSchedules)
      .where(inArray(emiSchedules.loanId, emiIds)).orderBy(asc(emiSchedules.loanId), desc(emiSchedules.version));
    const latest = new Map<string, number>();
    for (const v of versions) if (!latest.has(v.loanId)) latest.set(v.loanId, v.version);
    if (latest.size > 0) {
      const inst = await db.select({
        loanId: emiInstalments.loanId, version: emiInstalments.scheduleVersion, no: emiInstalments.no, dueDate: emiInstalments.dueDate,
        principalPaise: emiInstalments.principalPaise, interestPaise: emiInstalments.interestPaise, emiPaise: emiInstalments.emiPaise,
      }).from(emiInstalments).where(inArray(emiInstalments.loanId, [...latest.keys()])).orderBy(asc(emiInstalments.loanId), asc(emiInstalments.no));
      for (const i of inst) {
        if (latest.get(i.loanId) !== i.version) continue;
        const list = emiRows.get(i.loanId) ?? [];
        list.push(i);
        emiRows.set(i.loanId, list);
      }
    }
  }
  const byLoan = new Map<string, LoanEventLike[]>();
  for (const e of events) {
    const list = byLoan.get(e.loanId) ?? [];
    list.push(e);
    byLoan.set(e.loanId, list);
  }
  for (const l of loanRows) {
    const emi = emiRows.get(l.id);
    if (emi && l.schemeId && l.schemeVersion !== null) {
      out.set(l.id, emiBalanceOf(l.type, rawConfigs.get(`${l.schemeId}:${l.schemeVersion}`), emi, byLoan.get(l.id) ?? [], asOf));
      continue;
    }
    const cfg = l.schemeId && l.schemeVersion !== null ? configs.get(`${l.schemeId}:${l.schemeVersion}`) ?? 'UNREADABLE' : null;
    const result = loanBalance({
      source: l.source, loanDate: l.loanDate, openingAnchor: l.openingAnchor, scheme: cfg === 'UNREADABLE' ? null : cfg,
      schemeUnreadable: cfg === 'UNREADABLE', events: byLoan.get(l.id) ?? [],
    }, asOf);
    let ref: string | null = null;
    if (result.kind === 'UNREADABLE' && result.problem === 'UNAVAILABLE') {
      ref = randomBytes(4).toString('hex').toUpperCase();
      // Only the error name and the reference: messages may carry query parameters (personal data).
      console.error('[loans] balance failed', { name: result.error instanceof Error ? result.error.name : typeof result.error, ref });
    }
    out.set(l.id, result.kind === 'UNREADABLE'
      ? { balance: { ...ZERO }, unreadable: true, result, ref }
      : { balance: result.balance, unreadable: false, result, ref });
  }
  for (const id of ids) {
    if (!out.has(id)) out.set(id, { balance: { ...ZERO }, unreadable: true, result: { kind: 'UNREADABLE', problem: 'UNAVAILABLE' }, ref: null });
  }
  return out;
}

/** M2 I-2: an EMI loan's balance (readable unless its scheme or a rule MMGC still has to confirm stops it — then flagged). */
function emiBalanceOf(
  type: LoanType, rawConfig: unknown, rows: Parameters<typeof emiLoanInputs>[0], events: readonly (LoanEventLike & { id?: string })[], asOf: string,
): DerivedLoanBalance {
  try {
    const parsed = parseStoredLoanSchemeConfig(rawConfig, type);
    if (parsed.kind !== 'EMI') return { balance: { ...ZERO }, unreadable: true, result: { kind: 'UNREADABLE', problem: 'NOT_BOOKABLE' }, ref: null };
    const inputs = emiLoanInputs(rows, events.map((e) => ({ id: e.id ?? '', kind: e.kind, eventDate: e.eventDate, payload: e.payload })));
    const { balance, dues } = emiLoanBalance(inputs, parsed.config, asOf);
    return { balance, unreadable: false, result: { kind: 'EMI', balance, dues }, ref: null };
  } catch (e) {
    if (e instanceof SchemeConfigError || e instanceof EmiRuleRequiredError) {
      return { balance: { ...ZERO }, unreadable: true, result: { kind: 'UNREADABLE', problem: 'NOT_BOOKABLE' }, ref: null };
    }
    const ref = randomBytes(4).toString('hex').toUpperCase();
    console.error('[loans] EMI balance failed', { name: e instanceof Error ? e.name : typeof e, ref });
    return { balance: { ...ZERO }, unreadable: true, result: { kind: 'UNREADABLE', problem: 'UNAVAILABLE', error: e }, ref };
  }
}

/** Interest due as Stage 2's screens show it: interest + penal (penal is interest charged for lateness). */
export const interestDueOf = (b: LoanBalance): bigint => b.interestPaise + b.penalPaise;
