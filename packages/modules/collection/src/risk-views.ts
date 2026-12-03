// Stage 6 · A — what the risk screens and the dashboard show (read only). Every figure comes from the latest revaluation
// row (value, owed, LTV, band) or the ledger (the loan book) — never a second calculation.
import { sql, type DbOrTx } from '@mmgc/db';
import { stressTest, topBandOf, type LtvBandsV2 } from '@mmgc/domain';
import { assertCan, can, type Actor } from '@mmgc/platform';
import { riskSettings } from './revaluation';

export interface BandLoanRow {
  loanId: string; loanNo: string; customerId: string; customerName: string; branchId: string;
  valueKnown: boolean; valuePaise: bigint | null; owedPaise: bigint; ltvBps: number | null; customerLtvBps: number | null;
  band: number | null; previousBand: number | null; revaluedAt: Date;
}

type Row = { loan_id: string; loan_no: string; customer_id: string; customer_name: string; branch_id: string; value_known: boolean; value_paise: string | null; owed_paise: string; ltv_bps: number | null; customer_ltv_bps: number | null; band: number | null; previous_band: number | null; created_at: Date };

/** The branches the actor sees risk for (an OH: their own; MD and the others with risk.view everywhere: all). */
async function visibleBranches(db: DbOrTx, actor: Actor, perm: 'risk.view' | 'risk.stressTest' | 'dashboard.view'): Promise<string[]> {
  const all = (await db.execute(sql`SELECT id FROM branches`)).rows as { id: string }[];
  return all.map((b) => b.id).filter((id) => can(actor, perm, { branchId: id }));
}

/** The latest revaluation of every live gold loan in `branchIds`. */
async function latestRows(db: DbOrTx, branchIds: string[]): Promise<Row[]> {
  if (branchIds.length === 0) return [];
  const inB = sql.join(branchIds.map((id) => sql`${id}::uuid`), sql`, `);
  return (await db.execute(sql`
    SELECT DISTINCT ON (r.loan_id) r.loan_id, l.sub_head AS loan_no, r.customer_id, c.full_name AS customer_name, c.branch_id,
           r.value_known, r.value_paise::text, r.owed_paise::text, r.ltv_bps, r.customer_ltv_bps, r.band, r.previous_band, r.created_at
      FROM loan_revaluations r JOIN loans l ON l.id = r.loan_id JOIN customers c ON c.id = r.customer_id
     WHERE l.status::text <> 'CLOSED' AND c.branch_id IN (${inB})
     ORDER BY r.loan_id, r.created_at DESC`)).rows as Row[];
}

const toRow = (r: Row): BandLoanRow => ({
  loanId: r.loan_id, loanNo: r.loan_no, customerId: r.customer_id, customerName: r.customer_name, branchId: r.branch_id, valueKnown: r.value_known,
  valuePaise: r.value_paise === null ? null : BigInt(r.value_paise), owedPaise: BigInt(r.owed_paise), ltvBps: r.ltv_bps, customerLtvBps: r.customer_ltv_bps,
  band: r.band, previousBand: r.previous_band, revaluedAt: new Date(r.created_at),
});

/** risk.view — loans by band (all, one band, the value-unknown ones, or those whose band changed in the last day). */
export async function listBandLoans(db: DbOrTx, actor: Actor, filter: { band?: number | null; valueUnknown?: boolean; changed?: boolean } = {}): Promise<{
  rows: BandLoanRow[]; counts: number[]; valueUnknown: number; unbanded: number; bands: LtvBandsV2 | null; settingsMissing: string[];
}> {
  assertCan(actor, 'risk.view');
  const { bands, basis, scope } = await riskSettings(db);
  const all = (await latestRows(db, await visibleBranches(db, actor, 'risk.view'))).map(toRow);
  const counts = bands ? Array.from({ length: bands.limitsBps.length + 1 }, (_, i) => all.filter((r) => r.band === i).length) : [];
  const dayAgo = Date.now() - 86_400_000;
  const rows = all.filter((r) => (filter.band === undefined || filter.band === null || r.band === filter.band)
    && (!filter.valueUnknown || !r.valueKnown)
    && (!filter.changed || (r.revaluedAt.getTime() >= dayAgo && r.band !== null && r.previousBand !== null && r.band !== r.previousBand)))
    .sort((a, b) => (b.band ?? -1) - (a.band ?? -1) || (b.ltvBps ?? -1) - (a.ltvBps ?? -1));
  return {
    rows: rows.slice(0, 500), counts, bands,
    valueUnknown: all.filter((r) => !r.valueKnown).length, unbanded: all.filter((r) => r.valueKnown && r.band === null).length,
    settingsMissing: [!bands && 'ltv.bands', !basis && 'risk.ltvBasis', !scope && 'risk.ltvScope'].filter((x): x is string => Boolean(x)),
  };
}

/** risk.stressTest — the gold-fall test (PDF §9.1; any %, DV 6.025): per band, loans now and after the fall; the loans that
 *  would reach the top band. Bank pledges come with Stage 7 (pledgeStressEffect). */
export async function runStressTest(db: DbOrTx, actor: Actor, input: { fallBps: number }): Promise<{
  fallBps: number; bands: LtvBandsV2 | null; now: number[]; after: number[]; toTop: { loanId: string; loanNo: string; customerName: string; ltvBps: number; stressedLtvBps: number }[];
  pledges: null;
}> {
  assertCan(actor, 'risk.stressTest');
  const { bands } = await riskSettings(db);
  const rows = (await latestRows(db, await visibleBranches(db, actor, 'risk.stressTest'))).map(toRow).filter((r) => r.valuePaise !== null && r.valuePaise > 0n);
  const results = stressTest(rows.map((r) => ({ loanId: r.loanId, valuePaise: r.valuePaise!, owedPaise: r.owedPaise })), input.fallBps, bands);
  const n = bands ? bands.limitsBps.length + 1 : 0;
  const count = (k: 'band' | 'stressedBand') => Array.from({ length: n }, (_, i) => results.filter((x) => x[k] === i).length);
  const byId = new Map(rows.map((r) => [r.loanId, r]));
  const top = bands ? topBandOf(bands) : null;
  return {
    fallBps: input.fallBps, bands, now: count('band'), after: count('stressedBand'), pledges: null,
    toTop: top === null ? [] : results.filter((x) => x.stressedBand === top && x.band !== top)
      .map((x) => ({ loanId: x.loanId, loanNo: byId.get(x.loanId)!.loanNo, customerName: byId.get(x.loanId)!.customerName, ltvBps: x.ltvBps!, stressedLtvBps: x.stressedLtvBps! }))
      .sort((a, b) => b.stressedLtvBps - a.stressedLtvBps).slice(0, 200),
  };
}

/** The loan page's risk section: the latest revaluation and the band's name (null when never revalued). */
export async function riskSectionForLoan(db: DbOrTx, actor: Actor, loanId: string): Promise<(BandLoanRow & { bandLabel: string | null; openTask: boolean }) | null> {
  if (!can(actor, 'risk.view')) return null;
  const { bands } = await riskSettings(db);
  const [r] = (await db.execute(sql`
    SELECT r.loan_id, l.sub_head AS loan_no, r.customer_id, c.full_name AS customer_name, c.branch_id, r.value_known, r.value_paise::text, r.owed_paise::text,
           r.ltv_bps, r.customer_ltv_bps, r.band, r.previous_band, r.created_at,
           EXISTS (SELECT 1 FROM risk_band_tasks t WHERE t.closed_at IS NULL AND (t.loan_id = r.loan_id OR (t.subject_kind = 'CUSTOMER' AND t.subject_id = r.customer_id))) AS open_task
      FROM loan_revaluations r JOIN loans l ON l.id = r.loan_id JOIN customers c ON c.id = r.customer_id
     WHERE r.loan_id = ${loanId} ORDER BY r.created_at DESC LIMIT 1`)).rows as (Row & { open_task: boolean })[];
  if (!r || !can(actor, 'risk.view', { branchId: r.branch_id })) return null;
  return { ...toRow(r), bandLabel: bands && r.band !== null ? (bands.labels[r.band] ?? null) : null, openTask: r.open_task };
}

/** Customer 360: the customer's LTV (all live gold loans) and the worst loan's, from the latest revaluations. */
export async function worstLtvForCustomer(db: DbOrTx, actor: Actor, customerId: string): Promise<{ customerLtvBps: number | null; worstLtvBps: number | null; worstLoanNo: string | null; band: number | null; bandLabel: string | null } | null> {
  if (!can(actor, 'risk.view')) return null;
  const rows = (await db.execute(sql`
    SELECT DISTINCT ON (r.loan_id) r.loan_id, l.sub_head AS loan_no, r.ltv_bps, r.customer_ltv_bps, r.band, c.branch_id
      FROM loan_revaluations r JOIN loans l ON l.id = r.loan_id JOIN customers c ON c.id = r.customer_id
     WHERE r.customer_id = ${customerId} AND l.status::text <> 'CLOSED' ORDER BY r.loan_id, r.created_at DESC`)).rows as { loan_no: string; ltv_bps: number | null; customer_ltv_bps: number | null; band: number | null; branch_id: string }[];
  if (rows.length === 0 || !can(actor, 'risk.view', { branchId: rows[0]!.branch_id })) return null;
  const { bands } = await riskSettings(db);
  const worst = [...rows].filter((r) => r.ltv_bps !== null).sort((a, b) => b.ltv_bps! - a.ltv_bps!)[0];
  const band = rows.reduce<number | null>((m, r) => (r.band !== null && (m === null || r.band > m) ? r.band : m), null);
  return { customerLtvBps: rows[0]!.customer_ltv_bps, worstLtvBps: worst?.ltv_bps ?? null, worstLoanNo: worst?.loan_no ?? null, band, bandLabel: bands && band !== null ? (bands.labels[band] ?? null) : null };
}

/** dashboard.view — the loan book: principal outstanding per concern and loan type, from the ledger (LOAN_PRINCIPAL balances). */
export async function loanBook(db: DbOrTx, actor: Actor): Promise<{ concern: string; loanType: string; principalPaise: bigint; loans: number }[]> {
  assertCan(actor, 'dashboard.view');
  const rows = (await db.execute(sql`
    SELECT c.code AS concern, a.loan_type::text AS loan_type, (b.debit_paise - b.credit_paise)::text AS principal,
           (SELECT count(*)::int FROM loans l WHERE l.concern_id = a.concern_id AND l.type = a.loan_type AND l.status::text <> 'CLOSED') AS loans
      FROM ledger_accounts a JOIN ledger_account_balances b ON b.account_id = a.id JOIN concerns c ON c.id = a.concern_id
     WHERE a.kind = 'LOAN_PRINCIPAL' ORDER BY c.code, a.loan_type`)).rows as { concern: string; loan_type: string; principal: string; loans: number }[];
  return rows.map((r) => ({ concern: r.concern, loanType: r.loan_type, principalPaise: BigInt(r.principal), loans: r.loans }));
}

/** dashboard.view — workflow steps waiting past their deadline (stuck cases), by request type. */
export async function stuckCases(db: DbOrTx, actor: Actor): Promise<{ type: string; count: number }[]> {
  assertCan(actor, 'dashboard.view');
  const rows = (await db.execute(sql`
    SELECT r.type::text AS type, count(*)::int AS n FROM requests r
     WHERE r.status::text = 'PENDING' AND r.withdrawn_at IS NULL AND r.sla_due_at IS NOT NULL AND r.sla_due_at < now()
     GROUP BY 1 ORDER BY 2 DESC`)).rows as { type: string; n: number }[];
  return rows.map((r) => ({ type: r.type, count: r.n }));
}
