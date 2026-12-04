// Stage 7 · D2 — investor payout runs (PDF §7.7 "payouts prepared for approval … TDS deducted"; DV 7.210–7.216).
// Accounts prepares a run for a branch up to a date: every due (or earlier held) schedule line paid on or before it. A
// line is held, with the reason, when the investor has an open hold or has died, has no verified payout account, has no
// TDS profile yet, or the TDS rule says hold; the TDS of the rest is worked out across the run (tdsForRun). An MD
// approves the run when investments.payoutApproval asks (INVESTOR_PAYOUT_RUN). One Accounts person records each transfer
// (from MMGC's bank, date, UTR, bank slip); another confirms it from the bank statement, which posts INVESTOR_PAYOUT:
// Dr interest expense, Dr the investor's deposit (principal, at maturity), Cr TDS payable, Cr the bank. Payouts are by
// bank transfer only here (funding.cashAllowed.investorPayouts cash is not offered yet).
import {
  and, asc, counters, desc, eq, gte, inArray, investmentScheduleLines, investments, investorBankAccounts, investorHolds, investorPayoutRuns, investorPayouts,
  investors, isNull, ledgerAccounts, lte, requests, sql, staff, type DbOrTx,
} from '@mmgc/db';
import {
  INVESTOR_FILE_KEY, financialYearStart, payoutRunNeedsMd, tdsForRun,
  type InvestorForm, type InvestorPayoutHoldCode, type InvestorPayoutRunStatus, type InvestorPayoutStatus, type InvestorTdsProfile, type RunTdsLine,
} from '@mmgc/domain';
import { ensureAccount, post } from '@mmgc/ledger';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, assertDifferentPeople, can, completeActionItemsByDedupeKey, createActionItem,
  getRequiredSetting, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { closeToCompleteItem, raiseRequest } from '@mmgc/workflow';
import { maturityInstructions } from './investment-watch';
import { openingTdsSoFar } from './opening-investments';
import { z } from 'zod';

const uuid = z.uuid();
const isoDate = z.iso.date('Enter a date');
const istToday = (now = new Date()) => new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
const isSenior = (dob: string | null, on: string) => dob !== null && `${Number(on.slice(0, 4)) - 60}${on.slice(4)}` >= dob;

const prepareSchema = z.object({ branchId: uuid, upTo: isoDate }).strict();
const paySchema = z.object({
  payoutId: uuid, fromAccountId: uuid, paidOn: isoDate, paymentRef: z.string().trim().min(3, 'Enter the UTR').max(60), proofFileKey: z.string(),
}).strict();
const payoutOnly = z.object({ payoutId: uuid }).strict();
const withReason = z.object({ reason: z.string().trim().min(3, 'Write a few words').max(1000) });

async function nextRunRef(tx: DbOrTx): Promise<string> {
  await tx.insert(counters).values({ name: 'investor_payout_run.ref', nextValue: 1 }).onConflictDoNothing();
  const [r] = await tx.update(counters).set({ nextValue: sql`${counters.nextValue} + 1` }).where(eq(counters.name, 'investor_payout_run.ref'))
    .returning({ issued: sql<number>`${counters.nextValue} - 1` });
  return `IPR${String(r!.issued).padStart(5, '0')}`;
}

const HOLD_NOTE: Record<Exclude<InvestorPayoutHoldCode, 'TDS_HOLD' | 'MATURITY_INSTRUCTION'>, string> = {
  DECEASED: 'The investor has died; payouts wait for the claim (D3).',
  INVESTOR_HOLD: 'An open hold on the investor.',
  TDS_NOT_SET: 'Accounts has not set the investor\'s TDS profile.',
  NO_ACCOUNT: 'No verified payout account.',
};

/**
 * investments.payout.prepare — Accounts prepares the branch's payout run up to `upTo` (one open run per branch). Lines
 * already in an open run are not taken again. Refused until tds.investor and investments.payoutApproval are set.
 */
export async function preparePayoutRun(db: DbOrTx, actor: Actor, input: unknown): Promise<{ runId: string; ref: string; toPay: number; held: number; needsMd: boolean }> {
  assertCan(actor, 'investments.payout.prepare');
  const inp = parseInput(prepareSchema, input);
  if (!can(actor, 'investments.payout.prepare', { branchId: inp.branchId })) throw new NotFoundError('This branch was not found.');
  const tdsRule = await getRequiredSetting(db, 'tds.investor');
  const approval = await getRequiredSetting(db, 'investments.payoutApproval');
  return db.transaction(async (tx) => {
    const [open] = await tx.select({ ref: investorPayoutRuns.ref }).from(investorPayoutRuns)
      .where(and(eq(investorPayoutRuns.branchId, inp.branchId), inArray(investorPayoutRuns.status, ['AWAITING_APPROVAL', 'APPROVED'])));
    if (open) throw new ConflictError(`Run ${open.ref} is still open for this branch; finish or cancel it first.`);
    const lines = await tx.select({
      id: investmentScheduleLines.id, investmentId: investmentScheduleLines.investmentId, payDate: investmentScheduleLines.payDate, seq: investmentScheduleLines.seq,
      interestPaise: investmentScheduleLines.interestPaise, principalPaise: investmentScheduleLines.principalPaise, investorId: investments.investorId, invRef: investments.ref,
    }).from(investmentScheduleLines).innerJoin(investments, eq(investments.id, investmentScheduleLines.investmentId))
      .where(and(eq(investments.branchId, inp.branchId), inArray(investments.status, ['CONFIRMED', 'MATURED']), inArray(investmentScheduleLines.status, ['DUE', 'HELD']),
        lte(investmentScheduleLines.payDate, inp.upTo)))
      .orderBy(asc(investmentScheduleLines.payDate), asc(investments.ref), asc(investmentScheduleLines.seq))
      .for('update', { of: investmentScheduleLines });
    if (lines.length === 0) throw new ValidationError('No payout is due on or before that date.', { upTo: 'Nothing due' });
    const investorIds = [...new Set(lines.map((l) => l.investorId))];
    const people = await tx.select().from(investors).where(inArray(investors.id, investorIds));
    const holds = await tx.select({ investorId: investorHolds.investorId, kind: investorHolds.kind, note: investorHolds.note }).from(investorHolds)
      .where(and(inArray(investorHolds.investorId, investorIds), isNull(investorHolds.clearedAt)));
    const accounts = await tx.select({ id: investorBankAccounts.id, investorId: investorBankAccounts.investorId }).from(investorBankAccounts)
      .where(and(inArray(investorBankAccounts.investorId, investorIds), isNull(investorBankAccounts.retiredAt), sql`${investorBankAccounts.verifiedAt} IS NOT NULL`));
    const person = new Map(people.map((p) => [p.id, p]));
    const holdOf = new Map(holds.map((h) => [h.investorId, h]));
    const accountOf = new Map(accounts.map((a) => [a.investorId, a.id]));
    // TDS counted so far this financial year: payouts paid, or committed in another run.
    const earliestFy = financialYearStart(lines[0]!.payDate);
    const prior = await tx.select({
      investorId: investorPayouts.investorId, investmentId: investorPayouts.investmentId, payDate: investorPayouts.payDate,
      interestPaise: investorPayouts.interestPaise, tdsPaise: investorPayouts.tdsPaise,
    }).from(investorPayouts).where(and(inArray(investorPayouts.investorId, investorIds), inArray(investorPayouts.status, ['TO_PAY', 'PAYMENT_RECORDED', 'PAID']),
      gte(investorPayouts.payDate, earliestFy)));
    const scopeOf = (investorId: string, investmentId: string) => (tdsRule.countPer === 'INVESTOR' ? investorId : investmentId);
    const priorSums = new Map<string, { interestPaise: bigint; tdsPaise: bigint }>();
    // D4: what opening investments paid and deducted this year before go-live counts too.
    const opening = (await openingTdsSoFar(tx, investorIds, earliestFy)).map((o) => ({ investorId: o.investorId, investmentId: o.investmentId, payDate: o.fy, interestPaise: o.interestPaise, tdsPaise: o.tdsPaise }));
    for (const p of [...prior, ...opening]) {
      const k = `${scopeOf(p.investorId, p.investmentId)}|${financialYearStart(p.payDate)}`;
      const s = priorSums.get(k) ?? { interestPaise: 0n, tdsPaise: 0n };
      priorSums.set(k, { interestPaise: s.interestPaise + p.interestPaise, tdsPaise: s.tdsPaise + p.tdsPaise });
    }

    const instructions = await maturityInstructions(tx, [...new Set(lines.filter((l) => l.principalPaise > 0n).map((l) => l.investmentId))]);
    const preHold = new Map<string, { code: InvestorPayoutHoldCode; note: string }>();
    const tdsLines: RunTdsLine[] = [];
    for (const l of lines) {
      const v = person.get(l.investorId)!;
      const h = holdOf.get(l.investorId);
      if (v.status === 'DECEASED') preHold.set(l.id, { code: 'DECEASED', note: HOLD_NOTE.DECEASED });
      else if (h) preHold.set(l.id, { code: 'INVESTOR_HOLD', note: `${HOLD_NOTE.INVESTOR_HOLD} (${h.kind}: ${h.note})` });
      else if (!v.tdsSetAt) preHold.set(l.id, { code: 'TDS_NOT_SET', note: HOLD_NOTE.TDS_NOT_SET });
      else if (!accountOf.has(l.investorId)) preHold.set(l.id, { code: 'NO_ACCOUNT', note: HOLD_NOTE.NO_ACCOUNT });
      else if (l.principalPaise > 0n && instructions.get(l.investmentId) !== 'REPAY') {
        const ins = instructions.get(l.investmentId) ?? null;
        preHold.set(l.id, { code: 'MATURITY_INSTRUCTION', note: ins === null
          ? 'No maturity instruction from the investor, and none set for this case (Settings: investments at maturity).'
          : ins === 'RENEW' ? 'The investor renews at maturity; the principal is not paid out.' : 'The investor asked MMGC to hold the money at maturity.' });
      }
      else {
        const profile: InvestorTdsProfile = {
          form: v.form as InvestorForm, senior: isSenior(v.dateOfBirth, l.payDate), pan: v.panStatus, rateBps: v.tdsRateBps, form15Fy: v.form15Fy,
          lowerCert: v.lowerCertRateBps !== null && v.lowerCertFrom && v.lowerCertTo ? { rateBps: v.lowerCertRateBps, from: v.lowerCertFrom, to: v.lowerCertTo } : null,
        };
        tdsLines.push({ id: l.id, scope: scopeOf(l.investorId, l.investmentId), date: l.payDate, interestPaise: l.interestPaise, profile });
      }
    }
    const tds = tdsForRun(tdsRule, tdsLines, (scope, fy) => priorSums.get(`${scope}|${fy}`) ?? { interestPaise: 0n, tdsPaise: 0n });

    type Row = typeof investorPayouts.$inferInsert;
    const rows: (Row & { lineId: string })[] = [];
    let interest = 0n; let principal = 0n; let tdsTotal = 0n; let toPay = 0; let held = 0;
    const nets: bigint[] = [];
    for (const l of lines) {
      const base = {
        lineId: l.id, scheduleLineId: l.id, investmentId: l.investmentId, investorId: l.investorId, branchId: inp.branchId, payDate: l.payDate,
        interestPaise: l.interestPaise, principalPaise: l.principalPaise,
      };
      const ph = preHold.get(l.id);
      const r = tds.get(l.id);
      if (ph || r?.kind === 'HOLD') {
        held++;
        rows.push({ ...base, runId: '', tdsPaise: 0n, netPaise: l.interestPaise + l.principalPaise, tdsWhy: ph ? 'Not worked out: the payout is held.' : r!.why,
          status: 'HELD', holdCode: ph?.code ?? 'TDS_HOLD', holdNote: ph?.note ?? r!.why, bankAccountId: accountOf.get(l.investorId) ?? null });
        continue;
      }
      const cut = r!.kind === 'TDS' ? r!.tdsPaise : 0n;
      const net = l.interestPaise + l.principalPaise - cut;
      toPay++; interest += l.interestPaise; principal += l.principalPaise; tdsTotal += cut; nets.push(net);
      rows.push({ ...base, runId: '', tdsPaise: cut, netPaise: net, tdsWhy: r!.why, tdsRateBps: r!.kind === 'TDS' ? r!.rateBps : null, tdsSection: r!.kind === 'TDS' ? r!.section : null,
        status: 'TO_PAY', bankAccountId: accountOf.get(l.investorId)! });
    }
    const md = toPay > 0 ? payoutRunNeedsMd(approval, nets) : { needed: false, reason: 'ABOVE' as const, aboveCount: 0 };
    const ref = await nextRunRef(tx);
    const net = interest + principal - tdsTotal;
    const [run] = await tx.insert(investorPayoutRuns).values({
      ref, branchId: inp.branchId, upTo: inp.upTo, status: md.needed ? 'AWAITING_APPROVAL' : 'APPROVED', approvalRule: approval, toPay, held,
      interestPaise: interest, principalPaise: principal, tdsPaise: tdsTotal, netPaise: net, preparedBy: actor.staffId,
    }).returning({ id: investorPayoutRuns.id });
    const runId = run!.id;
    const inserted = await tx.insert(investorPayouts).values(rows.map(({ lineId: _l, ...r }) => ({ ...r, runId })))
      .returning({ id: investorPayouts.id, lineId: investorPayouts.scheduleLineId, status: investorPayouts.status, tdsPaise: investorPayouts.tdsPaise });
    for (const p of inserted) {
      await tx.update(investmentScheduleLines).set(p.status === 'TO_PAY'
        ? { status: 'IN_RUN', payoutRunId: runId, payoutId: p.id, tdsPaise: p.tdsPaise }
        : { status: 'HELD', payoutRunId: runId, payoutId: p.id, tdsPaise: null }).where(eq(investmentScheduleLines.id, p.lineId));
    }
    let requestId: string | null = null;
    if (md.needed) {
      const r = await raiseRequest(tx, actor, {
        type: 'INVESTOR_PAYOUT_RUN', subject: { type: 'PAYOUT_RUN', id: runId }, amountPaise: String(net),
        data: { runId, ref, upTo: inp.upTo, toPay, held, interestPaise: String(interest), principalPaise: String(principal), tdsPaise: String(tdsTotal), netPaise: String(net), reason: md.reason, aboveCount: md.aboveCount },
      });
      requestId = r.requestId;
      await tx.update(investorPayoutRuns).set({ requestId, version: 2 }).where(eq(investorPayoutRuns.id, runId));
    } else if (toPay > 0) {
      await toPayItem(tx, runId, ref, inp.branchId);
    } else {
      await tx.update(investorPayoutRuns).set({ status: 'COMPLETED', completedAt: new Date(), version: 2 }).where(eq(investorPayoutRuns.id, runId));
    }
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'investor_payout_run.prepared', entityType: 'investor_payout_run', entityId: runId,
      after: { ref, upTo: inp.upTo, toPay, held, interestPaise: String(interest), principalPaise: String(principal), tdsPaise: String(tdsTotal), netPaise: String(net), mdApproval: md.needed ? md.reason : null, requestId },
      ip: actor.ip,
    });
    return { runId, ref, toPay, held, needsMd: md.needed };
  });
}

async function toPayItem(tx: DbOrTx, runId: string, ref: string, branchId: string) {
  await createActionItem(tx, {
    kind: 'funding.investorPayoutRunToPay', assigneeRole: 'ACCOUNTS', branchId, entityType: 'investor_payout_run', entityId: runId,
    href: `/investments/payout-runs/${runId}`, params: { ref }, dedupeKey: `investorPayoutRun.toPay:${runId}`,
  });
}

async function lockRun(tx: DbOrTx, actor: Actor, runId: string, permission: 'investments.payout.prepare' | 'investments.payout.pay') {
  if (!uuid.safeParse(runId).success) throw new NotFoundError('This payout run was not found.');
  const [r] = await tx.select().from(investorPayoutRuns).where(eq(investorPayoutRuns.id, runId)).for('update');
  if (!r || !can(actor, permission, { branchId: r.branchId })) throw new NotFoundError('This payout run was not found.');
  return r;
}

/** A run waiting for its MD becomes APPROVED once the request is completed (and not withdrawn); returns the run's status now. */
async function settleApproval(tx: DbOrTx, actor: Actor, run: typeof investorPayoutRuns.$inferSelect): Promise<InvestorPayoutRunStatus> {
  if (run.status !== 'AWAITING_APPROVAL' || !run.requestId) return run.status;
  const [q] = await tx.select({ status: requests.status, withdrawnAt: requests.withdrawnAt }).from(requests).where(eq(requests.id, run.requestId));
  if (q?.status !== 'COMPLETED' || q.withdrawnAt) return run.status;
  await tx.update(investorPayoutRuns).set({ status: 'APPROVED', version: run.version + 1 }).where(eq(investorPayoutRuns.id, run.id));
  run.status = 'APPROVED'; run.version += 1;
  await closeToCompleteItem(tx, run.requestId, actor.staffId);
  await toPayItem(tx, run.id, run.ref, run.branchId);
  await recordAudit(tx, { actorStaffId: actor.staffId, action: 'investor_payout_run.approved', entityType: 'investor_payout_run', entityId: run.id, after: { requestId: run.requestId }, ip: actor.ip });
  return 'APPROVED';
}

async function lockPayout(tx: DbOrTx, actor: Actor, payoutId: string) {
  if (!uuid.safeParse(payoutId).success) throw new NotFoundError('This payout was not found.');
  const [p] = await tx.select().from(investorPayouts).where(eq(investorPayouts.id, payoutId));
  if (!p) throw new NotFoundError('This payout was not found.');
  const run = await lockRun(tx, actor, p.runId, 'investments.payout.pay');
  const [locked] = await tx.select().from(investorPayouts).where(eq(investorPayouts.id, payoutId)).for('update');
  return { p: locked!, run };
}

/**
 * investments.payout.pay — one Accounts person records the transfer of a payout: from which MMGC bank account, the date,
 * the UTR and the bank's slip (an investor file). Only once the run is approved, into the investor's verified, current
 * account; refused when a hold was placed (or the investor died) after the run was prepared — cancel that payout instead.
 */
export async function recordInvestorPayment(db: DbOrTx, actor: Actor, input: unknown): Promise<{ payoutId: string }> {
  assertCan(actor, 'investments.payout.pay');
  const inp = parseInput(paySchema, input);
  if (inp.paidOn > istToday()) throw new ValidationError('Not a future date.', { paidOn: 'Not in the future' });
  return db.transaction(async (tx) => {
    const { p, run } = await lockPayout(tx, actor, inp.payoutId);
    if (p.status !== 'TO_PAY') throw new ConflictError('This payout is not waiting to be paid.');
    const status = await settleApproval(tx, actor, run);
    if (status !== 'APPROVED') throw new ValidationError(status === 'AWAITING_APPROVAL' ? 'An MD must approve this run first.' : 'This run is closed.');
    if (INVESTOR_FILE_KEY.exec(inp.proofFileKey)?.[1] !== p.investorId) throw new ValidationError('Upload the bank slip again (the file does not belong to this investor).', { proofFileKey: 'Upload the slip' });
    const [from] = await tx.select({ kind: ledgerAccounts.kind, unavailable: ledgerAccounts.unavailable }).from(ledgerAccounts).where(eq(ledgerAccounts.id, inp.fromAccountId));
    if (!from || from.kind !== 'BANK' || from.unavailable) throw new ValidationError('Choose the MMGC bank account the money left from.', { fromAccountId: 'Choose a bank account' });
    const [v] = await tx.select({ status: investors.status }).from(investors).where(eq(investors.id, p.investorId));
    const [h] = await tx.select({ kind: investorHolds.kind }).from(investorHolds).where(and(eq(investorHolds.investorId, p.investorId), isNull(investorHolds.clearedAt)));
    if (v?.status === 'DECEASED' || h) throw new ValidationError('The investor is on hold now (or has died). Cancel this payout; it goes back to due.');
    const [a] = await tx.select({ id: investorBankAccounts.id }).from(investorBankAccounts)
      .where(and(eq(investorBankAccounts.id, p.bankAccountId!), isNull(investorBankAccounts.retiredAt), sql`${investorBankAccounts.verifiedAt} IS NOT NULL`));
    if (!a) throw new ValidationError('The investor\'s payout account changed after the run was prepared. Cancel this payout and prepare it again.');
    await tx.update(investorPayouts).set({
      status: 'PAYMENT_RECORDED', fromAccountId: inp.fromAccountId, paidOn: inp.paidOn, paymentRef: inp.paymentRef, proofFileKey: inp.proofFileKey,
      paidBy: actor.staffId, paidAt: new Date(), version: p.version + 1,
    }).where(eq(investorPayouts.id, p.id));
    await createActionItem(tx, {
      kind: 'funding.investorPaymentToConfirm', assigneeRole: 'ACCOUNTS', branchId: p.branchId, entityType: 'investor_payout', entityId: p.id,
      href: `/investments/payout-runs/${run.id}`, params: { ref: run.ref, utr: inp.paymentRef }, dedupeKey: `investorPayment.toConfirm:${p.id}`,
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'investor_payout.paid', entityType: 'investor_payout', entityId: p.id,
      after: { runId: run.id, paidOn: inp.paidOn, paymentRef: inp.paymentRef, netPaise: String(p.netPaise) }, ip: actor.ip,
    });
    return { payoutId: p.id };
  });
}

/**
 * investments.payout.pay — a different Accounts person confirms the transfer from the bank statement. Posts
 * INVESTOR_PAYOUT (one per payout): Dr investor interest (expense), Dr the investment's deposit (principal), Cr TDS
 * payable, Cr the bank (net). The schedule line is paid; the run completes when its last payout is paid; an investment
 * whose every line is paid is closed.
 */
export async function confirmInvestorPayment(db: DbOrTx, actor: Actor, input: unknown): Promise<{ payoutId: string; transactionId: string; runCompleted: boolean }> {
  assertCan(actor, 'investments.payout.pay');
  const inp = parseInput(payoutOnly, input);
  return db.transaction(async (tx) => {
    const { p, run } = await lockPayout(tx, actor, inp.payoutId);
    if (p.status !== 'PAYMENT_RECORDED') throw new ConflictError('This payout has no recorded payment waiting to be confirmed.');
    assertDifferentPeople(p.paidBy, actor.staffId, 'record and confirm the same investor payment');
    const [i] = await tx.select({ ref: investments.ref, status: investments.status }).from(investments).where(eq(investments.id, p.investmentId)).for('update');
    const [v] = await tx.select({ ref: investors.ref, fullName: investors.fullName }).from(investors).where(eq(investors.id, p.investorId));
    const [bank] = await tx.select({ code: ledgerAccounts.code }).from(ledgerAccounts).where(eq(ledgerAccounts.id, p.fromAccountId!));
    const entries: { accountCode: string; side: 'DR' | 'CR'; amountPaise: bigint }[] = [];
    if (p.interestPaise > 0n) {
      await ensureAccount(tx, { code: 'INVESTOR_INTEREST_EXPENSE', name: 'Interest paid to investors', type: 'EXPENSE', kind: 'INTEREST_EXPENSE' });
      entries.push({ accountCode: 'INVESTOR_INTEREST_EXPENSE', side: 'DR', amountPaise: p.interestPaise });
    }
    if (p.principalPaise > 0n) entries.push({ accountCode: `INVESTOR_DEPOSIT:${i!.ref}`, side: 'DR', amountPaise: p.principalPaise });
    if (p.tdsPaise > 0n) {
      await ensureAccount(tx, { code: 'TDS_PAYABLE_INVESTORS', name: 'TDS deducted from investor interest (owed to the government)', type: 'LIABILITY', kind: 'TDS_PAYABLE' });
      entries.push({ accountCode: 'TDS_PAYABLE_INVESTORS', side: 'CR', amountPaise: p.tdsPaise });
    }
    entries.push({ accountCode: bank!.code, side: 'CR', amountPaise: p.netPaise });
    const t = await post(tx, actor, {
      kind: 'INVESTOR_PAYOUT', businessDate: p.paidOn!, branchId: p.branchId, source: { type: 'investor_payout', id: p.id },
      narration: `Investor payout ${run.ref}: ${i!.ref} · ${v!.fullName} (${v!.ref}) (${p.paymentRef})`, entries,
    });
    await tx.update(investorPayouts).set({ status: 'PAID', checkedBy: actor.staffId, checkedAt: new Date(), ledgerTransactionId: t.transactionId, version: p.version + 1 })
      .where(eq(investorPayouts.id, p.id));
    await tx.update(investmentScheduleLines).set({ status: 'PAID', paidOn: p.paidOn, tdsPaise: p.tdsPaise }).where(eq(investmentScheduleLines.id, p.scheduleLineId));
    const [left] = await tx.select({ n: sql<number>`count(*)::int` }).from(investmentScheduleLines)
      .where(and(eq(investmentScheduleLines.investmentId, p.investmentId), sql`${investmentScheduleLines.status} <> 'PAID'`));
    if (left!.n === 0 && (i!.status === 'CONFIRMED' || i!.status === 'MATURED')) {
      await tx.update(investments).set({ status: 'CLOSED', version: sql`${investments.version} + 1` }).where(eq(investments.id, p.investmentId));
      await recordAudit(tx, { actorStaffId: actor.staffId, action: 'investment.closed', entityType: 'investment', entityId: p.investmentId, before: { status: i!.status }, after: { status: 'CLOSED', byPayout: p.id }, ip: actor.ip });
    }
    const runCompleted = await completeRunIfDone(tx, actor, run);
    await completeActionItemsByDedupeKey(tx, `investorPayment.toConfirm:${p.id}`, actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'investor_payout.confirmed', entityType: 'investor_payout', entityId: p.id,
      after: { runId: run.id, transactionId: t.transactionId, tdsPaise: String(p.tdsPaise), netPaise: String(p.netPaise) }, ip: actor.ip,
    });
    return { payoutId: p.id, transactionId: t.transactionId, runCompleted };
  });
}

async function completeRunIfDone(tx: DbOrTx, actor: Actor, run: typeof investorPayoutRuns.$inferSelect): Promise<boolean> {
  if (run.status !== 'APPROVED') return false;
  const [open] = await tx.select({ n: sql<number>`count(*)::int` }).from(investorPayouts)
    .where(and(eq(investorPayouts.runId, run.id), inArray(investorPayouts.status, ['TO_PAY', 'PAYMENT_RECORDED'])));
  if (open!.n > 0) return false;
  await tx.update(investorPayoutRuns).set({ status: 'COMPLETED', completedAt: new Date(), version: run.version + 1 }).where(eq(investorPayoutRuns.id, run.id));
  await completeActionItemsByDedupeKey(tx, `investorPayoutRun.toPay:${run.id}`, actor.staffId);
  await recordAudit(tx, { actorStaffId: actor.staffId, action: 'investor_payout_run.completed', entityType: 'investor_payout_run', entityId: run.id, ip: actor.ip });
  return true;
}

/** investments.payout.pay — the checker finds the recorded transfer wrong (not on the statement, wrong amount): it goes back to be paid. */
export async function rejectInvestorPayment(db: DbOrTx, actor: Actor, input: unknown): Promise<{ payoutId: string }> {
  assertCan(actor, 'investments.payout.pay');
  const inp = parseInput(payoutOnly.extend(withReason.shape), input);
  return db.transaction(async (tx) => {
    const { p } = await lockPayout(tx, actor, inp.payoutId);
    if (p.status !== 'PAYMENT_RECORDED') throw new ConflictError('This payout has no recorded payment waiting to be confirmed.');
    assertDifferentPeople(p.paidBy, actor.staffId, 'record and check the same investor payment');
    await tx.update(investorPayouts).set({ status: 'TO_PAY', fromAccountId: null, paidOn: null, paymentRef: null, proofFileKey: null, paidBy: null, paidAt: null, version: p.version + 1 })
      .where(eq(investorPayouts.id, p.id));
    await completeActionItemsByDedupeKey(tx, `investorPayment.toConfirm:${p.id}`, actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'investor_payout.payment_rejected', entityType: 'investor_payout', entityId: p.id, before: { paymentRef: p.paymentRef, paidOn: p.paidOn }, reason: inp.reason, ip: actor.ip });
    return { payoutId: p.id };
  });
}

/** investments.payout.pay — one unpaid payout is taken out of its run (a hold placed since, an account changed); its line goes back to due. */
export async function cancelInvestorPayout(db: DbOrTx, actor: Actor, input: unknown): Promise<{ payoutId: string; runCompleted: boolean }> {
  assertCan(actor, 'investments.payout.pay');
  const inp = parseInput(payoutOnly.extend(withReason.shape), input);
  return db.transaction(async (tx) => {
    const { p, run } = await lockPayout(tx, actor, inp.payoutId);
    if (p.status !== 'TO_PAY') throw new ConflictError('Only a payout not yet paid is taken out of its run.');
    await tx.update(investorPayouts).set({ status: 'CANCELLED', version: p.version + 1 }).where(eq(investorPayouts.id, p.id));
    await tx.update(investmentScheduleLines).set({ status: 'DUE', payoutRunId: null, payoutId: null, tdsPaise: null }).where(eq(investmentScheduleLines.id, p.scheduleLineId));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'investor_payout.cancelled', entityType: 'investor_payout', entityId: p.id, after: { runId: run.id }, reason: inp.reason, ip: actor.ip });
    const runCompleted = await completeRunIfDone(tx, actor, run);
    return { payoutId: p.id, runCompleted };
  });
}

/**
 * investments.payout.prepare — the run is cancelled (the MD rejected it, or it was prepared wrong): its unpaid payouts are
 * cancelled and their lines go back to due. Refused once any payment is recorded or paid.
 */
export async function cancelPayoutRun(db: DbOrTx, actor: Actor, input: unknown): Promise<{ runId: string }> {
  assertCan(actor, 'investments.payout.prepare');
  const inp = parseInput(z.object({ runId: uuid }).extend(withReason.shape).strict(), input);
  return db.transaction(async (tx) => {
    const run = await lockRun(tx, actor, inp.runId, 'investments.payout.prepare');
    if (run.status !== 'AWAITING_APPROVAL' && run.status !== 'APPROVED') throw new ConflictError('This run is already closed.');
    const ps = await tx.select().from(investorPayouts).where(eq(investorPayouts.runId, run.id)).for('update');
    if (ps.some((p) => p.status === 'PAYMENT_RECORDED' || p.status === 'PAID')) throw new ConflictError('Payments are recorded in this run; cancel the unpaid payouts one by one instead.');
    for (const p of ps) {
      if (p.status === 'TO_PAY') {
        await tx.update(investorPayouts).set({ status: 'CANCELLED', version: p.version + 1 }).where(eq(investorPayouts.id, p.id));
        await tx.update(investmentScheduleLines).set({ status: 'DUE', payoutRunId: null, payoutId: null, tdsPaise: null }).where(eq(investmentScheduleLines.id, p.scheduleLineId));
      }
    }
    await tx.update(investorPayoutRuns).set({ status: 'CANCELLED', cancelledBy: actor.staffId, cancelledAt: new Date(), cancelReason: inp.reason, version: run.version + 1 })
      .where(eq(investorPayoutRuns.id, run.id));
    await completeActionItemsByDedupeKey(tx, `investorPayoutRun.toPay:${run.id}`, actor.staffId);
    if (run.requestId) await closeToCompleteItem(tx, run.requestId, actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'investor_payout_run.cancelled', entityType: 'investor_payout_run', entityId: run.id, before: { status: run.status }, after: { status: 'CANCELLED' }, reason: inp.reason, ip: actor.ip });
    return { runId: run.id };
  });
}

// ---------------------------------------------------------------------------------------------------------------- reads

export interface PayoutRunSummary {
  id: string; ref: string; branchId: string; upTo: string; status: InvestorPayoutRunStatus; toPay: number; held: number; netPaise: bigint; tdsPaise: bigint;
  preparedAt: Date; paid: number;
}

/** investors.view — payout runs (branch-scoped), newest first. */
export async function listPayoutRuns(db: DbOrTx, actor: Actor): Promise<PayoutRunSummary[]> {
  assertCan(actor, 'investors.view');
  const rows = await db.select({
    id: investorPayoutRuns.id, ref: investorPayoutRuns.ref, branchId: investorPayoutRuns.branchId, upTo: investorPayoutRuns.upTo, status: investorPayoutRuns.status,
    toPay: investorPayoutRuns.toPay, held: investorPayoutRuns.held, netPaise: investorPayoutRuns.netPaise, tdsPaise: investorPayoutRuns.tdsPaise, preparedAt: investorPayoutRuns.preparedAt,
    paid: sql<number>`(SELECT count(*)::int FROM investor_payouts p WHERE p.run_id = "investor_payout_runs"."id" AND p.status = 'PAID')`,
  }).from(investorPayoutRuns).orderBy(desc(investorPayoutRuns.preparedAt)).limit(200);
  return rows.filter((r) => can(actor, 'investors.view', { branchId: r.branchId }));
}

export interface PayoutLineView {
  id: string; status: InvestorPayoutStatus; investmentId: string; investmentRef: string; investorId: string; investorName: string; investorRef: string; investorPhone: string;
  whatsappConsent: boolean; payDate: string; interestPaise: bigint; principalPaise: bigint; tdsPaise: bigint; netPaise: bigint; tdsRateBps: number | null; tdsSection: string | null;
  tdsWhy: string; holdCode: InvestorPayoutHoldCode | null; holdNote: string | null; accountLast4: string | null; accountBank: string | null;
  paidOn: string | null; paymentRef: string | null; paidBy: string | null; paidByName: string | null; checkedByName: string | null; fromAccountName: string | null;
}

export interface PayoutRunDetail {
  run: typeof investorPayoutRuns.$inferSelect;
  /** AWAITING_APPROVAL whose request an MD has approved shows as approved (it is settled on the first payment). */
  effectiveStatus: InvestorPayoutRunStatus;
  request: { id: string; ref: string; status: string } | null;
  preparedByName: string;
  payouts: PayoutLineView[];
}

/** investors.view — one run with its payouts. */
export async function getPayoutRun(db: DbOrTx, actor: Actor, runId: string): Promise<PayoutRunDetail> {
  assertCan(actor, 'investors.view');
  if (!uuid.safeParse(runId).success) throw new NotFoundError('This payout run was not found.');
  const [run] = await db.select().from(investorPayoutRuns).where(eq(investorPayoutRuns.id, runId));
  if (!run || !can(actor, 'investors.view', { branchId: run.branchId })) throw new NotFoundError('This payout run was not found.');
  const [req, [prep], rows] = await Promise.all([
    run.requestId ? db.select({ id: requests.id, ref: requests.ref, status: requests.status, withdrawnAt: requests.withdrawnAt }).from(requests).where(eq(requests.id, run.requestId)) : Promise.resolve([]),
    db.select({ name: staff.name }).from(staff).where(eq(staff.id, run.preparedBy)),
    db.select({
      id: investorPayouts.id, status: investorPayouts.status, investmentId: investorPayouts.investmentId, investmentRef: investments.ref, investorId: investorPayouts.investorId,
      investorName: investors.fullName, investorRef: investors.ref, investorPhone: investors.phone, consentAt: investors.whatsappConsentAt, payDate: investorPayouts.payDate,
      interestPaise: investorPayouts.interestPaise, principalPaise: investorPayouts.principalPaise, tdsPaise: investorPayouts.tdsPaise, netPaise: investorPayouts.netPaise,
      tdsRateBps: investorPayouts.tdsRateBps, tdsSection: investorPayouts.tdsSection, tdsWhy: investorPayouts.tdsWhy, holdCode: investorPayouts.holdCode, holdNote: investorPayouts.holdNote,
      accountLast4: investorBankAccounts.last4, accountBank: investorBankAccounts.bankName, paidOn: investorPayouts.paidOn, paymentRef: investorPayouts.paymentRef, paidBy: investorPayouts.paidBy,
      paidByName: sql<string | null>`(SELECT s.name FROM staff s WHERE s.id = ${investorPayouts.paidBy})`,
      checkedByName: sql<string | null>`(SELECT s.name FROM staff s WHERE s.id = ${investorPayouts.checkedBy})`,
      fromAccountName: sql<string | null>`(SELECT a.name FROM ledger_accounts a WHERE a.id = ${investorPayouts.fromAccountId})`,
    }).from(investorPayouts).innerJoin(investments, eq(investments.id, investorPayouts.investmentId)).innerJoin(investors, eq(investors.id, investorPayouts.investorId))
      .leftJoin(investorBankAccounts, eq(investorBankAccounts.id, investorPayouts.bankAccountId))
      .where(eq(investorPayouts.runId, run.id)).orderBy(asc(investorPayouts.payDate), asc(investments.ref)),
  ]);
  const r = req[0];
  const effectiveStatus: InvestorPayoutRunStatus = run.status === 'AWAITING_APPROVAL' && r?.status === 'COMPLETED' && !r.withdrawnAt ? 'APPROVED' : run.status;
  return {
    run, effectiveStatus, request: r ? { id: r.id, ref: r.ref, status: r.status } : null, preparedByName: prep?.name ?? '',
    payouts: rows.map(({ consentAt, ...p }) => ({ ...p, whatsappConsent: consentAt !== null })),
  };
}

/** investments.payout.pay — MMGC's bank accounts a payout may leave from. */
export async function payoutFromAccounts(db: DbOrTx, actor: Actor): Promise<{ id: string; name: string }[]> {
  assertCan(actor, 'investments.payout.pay');
  return db.select({ id: ledgerAccounts.id, name: ledgerAccounts.name }).from(ledgerAccounts)
    .where(and(eq(ledgerAccounts.kind, 'BANK'), eq(ledgerAccounts.unavailable, false))).orderBy(asc(ledgerAccounts.name));
}
