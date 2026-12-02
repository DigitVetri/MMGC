// Owner: Stage 4 track D (insurance check; worker job insurance-check, 0 6 * * * IST). Replace the bodies, keep the signatures.
// PDF §9.4: "the insured value of gold in the locker and in transit is compared with the gold actually held, with an
// alert if holdings exceed the cover". Alerts only — never blocks. The value held follows the MD's required setting
// insurance.check.valuationBasis (no default; while unset every coverage is recorded SETTING_NOT_SET and the MDs get
// custody.settingsMissing). One insurance_checks row per coverage per day (append-only; a re-run the same day adds
// nothing), and My-actions items for the MDs, one open per coverage, closed when the condition clears.
import {
  actionItems, and, appraisalGoldRates, asc, branches, custodyHandovers, eq, goldLots, goldRates, inArray, insuranceChecks, insurancePolicies, isNotNull,
  isNull, type DbOrTx, type Tx,
} from '@mmgc/db';
import { deriveLoanBalances } from '@mmgc/customers';
import { insuranceStatus, todayIST, type ApprovedGoldRate, type InsuranceCheckSetting, type InsuranceCheckStatus } from '@mmgc/domain';
import { dayLabel } from '@mmgc/lending';
import {
  SettingUnreadableError, assertCan, completeActionItemsByDedupeKey, createActionItem, getSettingStrict, refreshOpenActionItemParams, type Actor,
} from '@mmgc/platform';
import { allBranchTransitInForce, buildCoverages, type CheckLot, type CheckPolicy, type Coverage, type CoverageLabelParts } from './d-insurance-core';
import { oneQueryAtATime } from './d-one-at-a-time';
import { valueLot, type PositionLotData } from './d-position-core';
import { latestApprovedRates, loadHeldLots, scopeLocations, withLines, type HeldLot } from './d-position-data';
import type { InsuranceCheckRunResult } from './types';

const SETTING_KEY = 'insurance.check';
const SETTING_LABEL = 'the insurance check (how gold is valued against the cover)';
const ITEM_KINDS = ['insurance.exceedsCover', 'insurance.noPolicy', 'insurance.expiring', 'insurance.checkBlocked'] as const;
const HREF = '/custody/insurance';

/**
 * Why a coverage could not be valued, in plain words: insurance.checkBlocked's {reason} (the contract's item message
 * takes a ready phrase). The screens show the reasons by key from insurance.json (check.unvalued.*).
 */
const UNVALUED_TEXT: Record<string, string> = {
  NO_APPROVED_RATE: 'no approved gold rate for some of the gold',
  REFERENCE_CORRECTED: 'a lot whose weight was corrected cannot be split by purity',
  NO_BOOKING_RATE: 'the booking rate of some lots is not known',
  NO_OPEN_LOAN: 'some lots have no open loan',
  BALANCE_UNREADABLE: 'the balance of some loans could not be worked out',
};

type HeldWithLines = HeldLot & { lines: PositionLotData['lines'] };

/** Each held lot's value under the valuation basis (null with the reason when it has none). */
async function valueByBasis(
  db: DbOrTx, lots: readonly HeldWithLines[], s: InsuranceCheckSetting, day: string,
): Promise<{ values: Map<string, { value: bigint | null; why: string | null }>; rateDate: string | null }> {
  const out = new Map<string, { value: bigint | null; why: string | null }>();
  if (s.valuationBasis === 'METAL_VALUE_LATEST_APPROVED_RATE') {
    const rates = await latestApprovedRates(db, day);
    for (const l of lots) {
      const v = valueLot(l, rates);
      out.set(l.lotId, { value: v.valuePaise, why: v.valuePaise !== null ? null : v.unsplitMg !== 0 || l.lines.length === 0 ? 'REFERENCE_CORRECTED' : 'NO_APPROVED_RATE' });
    }
    return { values: out, rateDate: rates.rateDate };
  }
  if (s.valuationBasis === 'METAL_VALUE_BOOKING_RATE') {
    // The rates the open loan's appraisal was valued at (appraisal_gold_rates), one date per appraisal.
    const appraisalIds = [...new Set(lots.flatMap((l) => (l.appraisalId ? [l.appraisalId] : [])))];
    const rows = appraisalIds.length === 0 ? [] : await db
      .select({ appraisalId: appraisalGoldRates.appraisalId, id: goldRates.id, purity: goldRates.purity, rateDate: goldRates.rateDate, ratePaisePerGram: goldRates.ratePaisePerGram })
      .from(appraisalGoldRates).innerJoin(goldRates, eq(goldRates.id, appraisalGoldRates.goldRateId))
      .where(inArray(appraisalGoldRates.appraisalId, appraisalIds));
    const byAppraisal = new Map<string, ApprovedGoldRate[]>();
    for (const r of rows) byAppraisal.set(r.appraisalId, [...(byAppraisal.get(r.appraisalId) ?? []), r]);
    for (const l of lots) {
      const rates = l.appraisalId ? byAppraisal.get(l.appraisalId) ?? [] : [];
      const dates = new Set(rates.map((r) => r.rateDate));
      if (rates.length === 0 || dates.size !== 1) {
        out.set(l.lotId, { value: null, why: 'NO_BOOKING_RATE' });
        continue;
      }
      const v = valueLot(l, { rateDate: rates[0]!.rateDate, rates });
      out.set(l.lotId, { value: v.valuePaise, why: v.valuePaise !== null ? null : v.unsplitMg !== 0 || l.lines.length === 0 ? 'REFERENCE_CORRECTED' : 'NO_BOOKING_RATE' });
    }
    return { values: out, rateDate: null };
  }
  // LOAN_PRINCIPAL_OUTSTANDING: the open loan's principal still owed (deriveLoanBalances — the one balance reader), its
  // queries sent one at a time (it uses Promise.all, and `db` may be a transaction — see d-one-at-a-time.ts).
  const balances = await deriveLoanBalances(oneQueryAtATime(db), lots.flatMap((l) => (l.loanId ? [l.loanId] : [])), day);
  for (const l of lots) {
    const b = l.loanId ? balances.get(l.loanId) : undefined;
    if (!b) out.set(l.lotId, { value: null, why: 'NO_OPEN_LOAN' });
    // No loan events at all (NONE) is not a zero balance: it cannot be valued either (never a silent zero).
    else if (b.unreadable || b.result.kind === 'NONE') out.set(l.lotId, { value: null, why: 'BALANCE_UNREADABLE' });
    else out.set(l.lotId, { value: b.balance.principalPaise, why: null });
  }
  return { values: out, rateDate: null };
}

/** Every ACTIVE policy (any dates — future ones are renewals). */
async function activePolicies(db: DbOrTx): Promise<CheckPolicy[]> {
  return db.select({
    id: insurancePolicies.id, policyNo: insurancePolicies.policyNo, coverPaise: insurancePolicies.coverPaise, scope: insurancePolicies.scope,
    branchId: insurancePolicies.branchId, locationIds: insurancePolicies.locationIds, validFrom: insurancePolicies.validFrom, validTo: insurancePolicies.validTo,
  }).from(insurancePolicies).where(eq(insurancePolicies.status, 'ACTIVE'));
}

/**
 * The coverages of the day with what each holds, valued per the setting. `transitOf` (the pickup check, under C's
 * locks, for the picked-up lot's branch): only the gold on the road that the pickup's coverages hold is read and valued
 * — that branch's, or every branch's when an all-branch transit policy is in force; the counters and lockers are never
 * touched (review I4).
 */
async function coveragesOf(db: DbOrTx, day: string, setting: InsuranceCheckSetting | null, opts: { transitOf?: string } = {}) {
  // One query after another, never Promise.all: inside a transaction `db` is one connection (see custodySettings).
  const policies = await activePolicies(db);
  const lots0 = opts.transitOf === undefined
    ? await loadHeldLots(db, null)
    : await loadHeldLots(db, allBranchTransitInForce(policies, day) ? null : opts.transitOf, { onlyInTransit: true });
  // Purity lines only when the basis values metal (the principal basis and an unset setting never read them).
  const needsLines = setting !== null && setting.valuationBasis !== 'LOAN_PRINCIPAL_OUTSTANDING';
  const held = needsLines ? await withLines(db, lots0) : lots0.map((l) => ({ ...l, lines: [] }));
  const valued = setting ? await valueByBasis(db, held, setting, day) : { values: new Map(), rateDate: null };
  // Counter / locker names are only needed for their coverages (none on the pickup path).
  const locations = opts.transitOf !== undefined ? [] : await scopeLocations(db, null, held.flatMap((l) => (l.locationId ? [l.locationId] : [])));
  const branchRows = await db.select({ id: branches.id, name: branches.name }).from(branches);
  const lots: CheckLot[] = held.map((l) => {
    const v = valued.values.get(l.lotId) as { value: bigint | null; why: string | null } | undefined;
    return {
      lotId: l.lotId, branchId: l.branchId, location: l.location, locationId: l.locationId, referenceNetMg: l.referenceNetMg,
      heldValuePaise: v?.value ?? null, unvaluedReason: v ? v.why : 'SETTING_NOT_SET',
    };
  });
  const coverages = buildCoverages({
    day, policies, lots, locationLabels: new Map(locations.map((l) => [l.id, l.label])), branchNames: new Map(branchRows.map((b) => [b.id, b.name])),
  });
  return { coverages, rateDate: valued.rateDate };
}

interface Evaluated {
  coverage: Coverage;
  status: InsuranceCheckStatus;
  flags: { exceedsCover: boolean; expiring: boolean; earlyWarning: boolean; daysToExpiry: number | null };
}

const evaluate = (c: Coverage, s: InsuranceCheckSetting | null, day: string): Evaluated => {
  if (!s) return { coverage: c, status: 'SETTING_NOT_SET', flags: { exceedsCover: false, expiring: false, earlyWarning: false, daysToExpiry: null } };
  const input = {
    coverPaise: c.coverPaise, validTo: c.coveredUntil, asOf: day, expiryWarningDays: s.expiryWarningDays, earlyWarningPercentOfCover: s.earlyWarningPercentOfCover,
  };
  const r = insuranceStatus({ ...input, heldPaise: c.heldValuePaise });
  const flags = (x: typeof r) => ({ exceedsCover: x.exceedsCover, expiring: x.expiring, earlyWarning: x.earlyWarning, daysToExpiry: x.daysToExpiry });
  if (r.status !== 'NO_RATE') return { coverage: c, status: r.status, flags: flags(r) };
  // Review I2: some lots have no value. The valued ones are an exact lower bound of the gold held, so when they alone
  // are above the cover the holdings exceed it whatever the rest is worth — the PDF's alert, no MMGC rule assumed. Below
  // the cover the answer is unknown: NO_RATE (the early warning flag is set only when the lower bound reaches it).
  const lower = insuranceStatus({ ...input, heldPaise: c.valuedPaise });
  return { coverage: c, status: lower.exceedsCover ? 'EXCEEDS_COVER' : 'NO_RATE', flags: flags(lower) };
};

/** The reasons some lots have no value, in plain words (insurance.checkBlocked's {reason}). */
const unvaluedText = (c: Coverage) => `${c.label}: ${Object.keys(c.unvalued).sort().map((k) => UNVALUED_TEXT[k] ?? k).join('; ')}`;

/** Writes the check row (once per day / coverage / trigger) and raises the coverage's items; returns the dedupe keys raised and how many are new. */
async function record(
  db: DbOrTx, e: Evaluated, ctx: { day: string; trigger: 'DAILY' | 'PICKUP'; triggerRef: string | null; setting: InsuranceCheckSetting | null; rateDate: string | null },
): Promise<{ keys: string[]; raised: number }> {
  const c = e.coverage;
  await db.insert(insuranceChecks).values({
    checkDate: ctx.day, scope: c.scope, coverageKey: c.key, triggerKind: ctx.trigger, triggerRef: ctx.triggerRef, policyIds: c.policies.map((p) => p.id),
    heldNetMg: c.heldNetMg, heldValuePaise: ctx.setting ? c.heldValuePaise : null, rateDate: ctx.setting ? ctx.rateDate : null, coverPaise: c.coverPaise,
    status: e.status, valuationBasis: ctx.setting?.valuationBasis ?? null,
    details: {
      label: c.label, labelParts: c.labelParts, lots: c.lotIds.length, unvalued: c.unvalued, coveredUntil: c.coveredUntil, ...e.flags,
      // The valued part (exact; a lower bound when some lots have none) and how many lots have none (review I2).
      valuedPaise: ctx.setting ? c.valuedPaise.toString() : null, unvaluedLots: c.unvaluedLots,
      earlyWarningPercentOfCover: ctx.setting?.earlyWarningPercentOfCover ?? null,
    },
  }).onConflictDoNothing();
  if (!ctx.setting) return { keys: [], raised: 0 };
  const items: Parameters<typeof createActionItem>[1][] = [];
  const base = { assigneeRole: 'MD' as const, href: HREF, entityType: 'insurance_coverage' };
  if (e.flags.exceedsCover) items.push({ ...base, kind: 'insurance.exceedsCover', params: { coverage: c.label }, dedupeKey: `insurance.exceedsCover:${c.key}` });
  if (e.status === 'NO_POLICY' && c.heldNetMg > 0) items.push({ ...base, kind: 'insurance.noPolicy', params: { coverage: c.label }, dedupeKey: `insurance.noPolicy:${c.key}` });
  // Lots without a value are reported even when the valued ones already prove the cover is exceeded (I2).
  if (c.unvaluedLots > 0 && (e.status === 'NO_RATE' || e.status === 'EXCEEDS_COVER')) {
    items.push({ ...base, kind: 'insurance.checkBlocked', params: { reason: unvaluedText(c) }, dedupeKey: `insurance.checkBlocked:${c.key}` });
  }
  if (e.flags.expiring && ctx.trigger === 'DAILY') {
    for (const p of c.notRenewed) {
      const days = (Date.parse(p.validTo) - Date.parse(ctx.day)) / 86_400_000;
      if (days > ctx.setting.expiryWarningDays) continue;
      items.push({
        ...base, kind: 'insurance.expiring', entityType: 'insurance_policy', entityId: p.id, params: { policyNo: p.policyNo, date: dayLabel(p.validTo) },
        dedupeKey: `insurance.expiring:${p.id}`,
      });
    }
  }
  let raised = 0;
  for (const i of items) {
    if (await createActionItem(db, i)) raised += 1;
    // Already open: it says what holds today (e.g. the reason changed from no rate to a corrected weight) — review m3.
    else await refreshOpenActionItemParams(db, i.dedupeKey!, i.params ?? {});
  }
  return { keys: items.map((i) => i.dedupeKey!), raised };
}

/**
 * Closes the open insurance items whose dedupe key is in `candidates` but not raised again — in dedupe-key order on
 * every path (daily and pickup), so two checks at once take the same rows in the same order (review m4).
 */
async function closeCleared(db: DbOrTx, candidates: readonly string[], raised: ReadonlySet<string>): Promise<void> {
  for (const k of [...new Set(candidates)].sort()) if (!raised.has(k)) await completeActionItemsByDedupeKey(db, k);
}

/** The required setting: null while unset (raises custody.settingsMissing); 'UNREADABLE' when a stored value no longer validates. */
async function readSetting(db: DbOrTx): Promise<InsuranceCheckSetting | null | 'UNREADABLE'> {
  try {
    return await getSettingStrict(db, SETTING_KEY);
  } catch (e) {
    if (e instanceof SettingUnreadableError) return 'UNREADABLE';
    throw e;
  }
}

async function settingProblem(db: DbOrTx, s: null | 'UNREADABLE'): Promise<number> {
  const made = s === null
    ? await createActionItem(db, {
      kind: 'custody.settingsMissing', assigneeRole: 'MD', href: '/admin/settings', params: { setting: SETTING_LABEL },
      dedupeKey: `custody.settingsMissing:${SETTING_KEY}`,
    })
    : await createActionItem(db, {
      kind: 'insurance.checkBlocked', assigneeRole: 'MD', href: '/admin/settings',
      params: { reason: 'the saved insurance check setting can no longer be read — an MD must save it again in Settings' },
      dedupeKey: 'insurance.checkBlocked:SETTING',
    });
  return made ? 1 : 0;
}

/**
 * Daily, per coverage: held value per insurance.check.valuationBasis vs active cover → insurance_checks row
 * (insuranceStatus) and items insurance.exceedsCover / expiring / noPolicy / checkBlocked, deduped per coverage. Unset
 * setting → SETTING_NOT_SET + MD item. Alerts only (PDF §9.4).
 */
export async function runInsuranceCheck(db: DbOrTx, now?: Date): Promise<InsuranceCheckRunResult> {
  const day = todayIST(now ?? new Date());
  return db.transaction(async (tx) => {
    const s = await readSetting(tx);
    if (s === 'UNREADABLE') return { checkDate: day, rows: [], raised: await settingProblem(tx, s) };
    let raised = 0;
    if (s === null) raised += await settingProblem(tx, null);
    else {
      await completeActionItemsByDedupeKey(tx, `custody.settingsMissing:${SETTING_KEY}`);
      await completeActionItemsByDedupeKey(tx, 'insurance.checkBlocked:SETTING');
    }
    const { coverages, rateDate } = await coveragesOf(tx, day, s);
    const raisedKeys = new Set<string>();
    const rows: InsuranceCheckRunResult['rows'] = [];
    for (const c of coverages) {
      const e = evaluate(c, s, day);
      const r = await record(tx, e, { day, trigger: 'DAILY', triggerRef: null, setting: s, rateDate });
      raised += r.raised;
      for (const k of r.keys) raisedKeys.add(k);
      rows.push({ coverageKey: c.key, status: e.status });
    }
    // Close what cleared: every open insurance item (any coverage, any policy) not raised again today.
    if (s !== null) {
      const open = await tx.select({ key: actionItems.dedupeKey }).from(actionItems)
        .where(and(isNull(actionItems.doneAt), inArray(actionItems.kind, [...ITEM_KINDS]), isNotNull(actionItems.dedupeKey)))
        .orderBy(asc(actionItems.dedupeKey));
      await closeCleared(tx, open.flatMap((o) => (o.key && o.key !== 'insurance.checkBlocked:SETTING' ? [o.key] : [])), raisedKeys);
    }
    return { checkDate: day, rows, raised };
  });
}

/** One coverage as compared right now (not stored): the insurance screen's live view. */
export interface CoverageNow {
  key: string;
  scope: Coverage['scope'];
  label: string;
  labelParts: CoverageLabelParts;
  heldNetMg: number;
  heldValuePaise: bigint | null;
  /** The valued part: exact; a lower bound of the held value when `unvaluedLots` > 0 (null while the setting is unset). */
  valuedPaise: bigint | null;
  unvaluedLots: number;
  coverPaise: bigint | null;
  coveredUntil: string | null;
  status: InsuranceCheckStatus;
  earlyWarning: boolean;
  policyNos: string[];
  unvalued: Record<string, number>;
}

/**
 * insurance.view — the comparison as it stands now (the same code as the daily check, nothing written), so a policy
 * just saved shows its effect at once. The stored checks are the record; this is the live view.
 */
export async function insuranceComparisonNow(
  db: DbOrTx, actor: Actor, now?: Date,
): Promise<{ day: string; setting: 'SET' | 'NOT_SET' | 'UNREADABLE'; rateDate: string | null; rows: CoverageNow[] }> {
  assertCan(actor, 'insurance.view');
  const day = todayIST(now ?? new Date());
  const s = await readSetting(db);
  if (s === 'UNREADABLE') return { day, setting: 'UNREADABLE', rateDate: null, rows: [] };
  const { coverages, rateDate } = await coveragesOf(db, day, s);
  return {
    day, setting: s ? 'SET' : 'NOT_SET', rateDate,
    rows: coverages.map((c) => {
      const e = evaluate(c, s, day);
      return {
        key: c.key, scope: c.scope, label: c.label, labelParts: c.labelParts, heldNetMg: c.heldNetMg, heldValuePaise: s ? c.heldValuePaise : null,
        valuedPaise: s ? c.valuedPaise : null, unvaluedLots: c.unvaluedLots, coverPaise: c.coverPaise,
        coveredUntil: c.coveredUntil, status: e.status, earlyWarning: e.flags.earlyWarning, policyNos: c.policies.map((p) => p.policyNo), unvalued: c.unvalued,
      };
    }),
  };
}

/** After a runner pickup (C calls it inside the receipt's transaction, before the audit row): the IN_TRANSIT cover; alert only. */
export async function checkTransitCover(tx: Tx, input: { handoverId: string; now?: Date }): Promise<void> {
  const day = todayIST(input.now ?? new Date());
  try {
    // A savepoint: a failure here never undoes the pickup (the PDF says alert, never block).
    await tx.transaction(async (sp) => {
      const [h] = await sp.select({ ref: custodyHandovers.ref, toKind: custodyHandovers.toKind, branchId: goldLots.branchId })
        .from(custodyHandovers).innerJoin(goldLots, eq(goldLots.id, custodyHandovers.lotId)).where(eq(custodyHandovers.id, input.handoverId));
      if (!h || h.toKind !== 'STAFF') return; // only gold that went onto the road
      const s = await readSetting(sp);
      if (s === 'UNREADABLE' || s === null) {
        await settingProblem(sp, s);
        if (s === 'UNREADABLE') return;
      }
      // Only the gold on the road that this pickup's coverages hold is read under C's locks (I4).
      const { coverages, rateDate } = await coveragesOf(sp, day, s, { transitOf: h.branchId });
      const relevant = coverages.filter((c) => c.key === 'TRANSIT' || c.key === `TRANSIT:BRANCH:${h.branchId}`);
      const raisedKeys = new Set<string>();
      for (const c of relevant) {
        const r = await record(sp, evaluate(c, s, day), { day, trigger: 'PICKUP', triggerRef: h.ref, setting: s, rateDate });
        for (const k of r.keys) raisedKeys.add(k);
      }
      if (s !== null) {
        await closeCleared(sp, relevant.flatMap((c) => ['exceedsCover', 'noPolicy', 'checkBlocked'].map((k) => `insurance.${k}:${c.key}`)), raisedKeys);
      }
    });
  } catch (e) {
    console.error('[insurance] transit cover check failed', { name: e instanceof Error ? e.name : typeof e });
    await createActionItem(tx, {
      kind: 'insurance.checkBlocked', assigneeRole: 'MD', href: HREF, params: { reason: 'the insurance check after a runner pickup failed; it runs again tomorrow' },
      dedupeKey: 'insurance.checkBlocked:PICKUP',
    });
  }
}

// The insurance screen's reads (d-insurance-read.ts), exported through this track-owned entry (index.ts is shared).
export { insuranceOverview, policyFileKeyForEdit, type CheckView, type InsuranceOverview, type PolicyView } from './d-insurance-read';
export type { CoverageLabelParts } from './d-insurance-core';
