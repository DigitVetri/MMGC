// Stage 7 · D3 — maturities, an investor's death, and statements (PDF §7.7 "statements … on WhatsApp, maturities flagged
// well in advance"; DV 7.198–7.202, 7.216, 7.232–7.236).
// - The daily watch flags a maturity to Investment, Accounts and the MDs at investments.notices.maturityFlagDays, asks
//   Investment to get the investor's instruction at askInvestorDays, and marks the investment MATURED on its date.
// - The instruction (REPAY / RENEW / HOLD) is recorded by Investment; with none, investments.maturity.noInstruction applies.
//   A payout run pays the principal only on REPAY; RENEW / HOLD hold the maturity payout (preparePayoutRun).
// - A death is recorded with the date and the certificate (investors.hold); it places a DEATH hold, so every payout is
//   held, and asks an MD to take the claim per investments.onDeath.
// - A statement is read for any period: the payouts paid in it (interest, TDS, net, UTR) and what runs now; the yearly
//   summary is the financial year's interest and TDS. Sent by wa.me only with the investor's consent.
import {
  and, asc, eq, gte, inArray, investmentScheduleLines, investments, investorHolds, investorPayouts, investors, isNull, lte, sql, type DbOrTx,
} from '@mmgc/db';
import { INVESTOR_FILE_KEY, MATURITY_INSTRUCTIONS, addDays, financialYearStart, type MaturityInstruction } from '@mmgc/domain';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, can, completeActionItemsByDedupeKey, createActionItem, getRequiredSetting, getSetting,
  parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { z } from 'zod';
import { lockInvestor } from './investors';

const uuid = z.uuid();
const isoDate = z.iso.date('Enter a date');
const istToday = (now = new Date()) => new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

// ------------------------------------------------------------------------------------------------------- maturities

/** Daily (IST): maturity flags, the ask-the-investor item, and CONFIRMED → MATURED on the maturity date. Idempotent. */
export async function runInvestmentMaturityWatch(db: DbOrTx, today: string = istToday()): Promise<{ flags: number; asks: number; matured: number }> {
  const notices = await getSetting(db, 'investments.notices');
  const out = { flags: 0, asks: 0, matured: 0 };
  const horizon = addDays(today, Math.max(...notices.maturityFlagDays, notices.askInvestorDays));
  const rows = await db.select({
    id: investments.id, ref: investments.ref, branchId: investments.branchId, maturityDate: investments.maturityDate, instruction: investments.maturityInstruction,
    name: investors.fullName,
  }).from(investments).innerJoin(investors, eq(investors.id, investments.investorId))
    .where(and(eq(investments.status, 'CONFIRMED'), lte(investments.maturityDate, horizon)));
  for (const i of rows) {
    const left = daysBetween(today, i.maturityDate!);
    if (left <= 0) {
      await db.transaction(async (tx) => {
        await tx.update(investments).set({ status: 'MATURED', version: sql`${investments.version} + 1` }).where(and(eq(investments.id, i.id), eq(investments.status, 'CONFIRMED')));
        await recordAudit(tx, { actorStaffId: null, action: 'investment.matured', entityType: 'investment', entityId: i.id, after: { status: 'MATURED', maturityDate: i.maturityDate } });
      });
      out.matured++;
      continue;
    }
    const base = { entityType: 'investment', entityId: i.id, branchId: i.branchId, href: `/investments/${i.id}`, params: { ref: i.ref, name: i.name, date: i.maturityDate!, days: left } };
    for (const d of notices.maturityFlagDays) {
      if (left > d) continue;
      for (const role of ['INVESTMENT', 'ACCOUNTS', 'MD'] as const) {
        if (await createActionItem(db, { ...base, kind: 'funding.investmentMaturing', assigneeRole: role, dedupeKey: `investment.maturing:${i.id}:${d}:${role}` })) out.flags++;
      }
    }
    if (!i.instruction && left <= notices.askInvestorDays
      && await createActionItem(db, { ...base, kind: 'funding.investmentAskInvestor', assigneeRole: 'INVESTMENT', dedupeKey: `investment.askInvestor:${i.id}` })) out.asks++;
  }
  return out;
}

const instructionSchema = z.object({
  investmentId: uuid, instruction: z.enum(MATURITY_INSTRUCTIONS, 'Choose what the investor wants'), note: z.string().trim().min(3, 'Write how the investor told you').max(500),
}).strict();

/**
 * investments.record — Investment records the investor's instruction at maturity (DV 7.198, 7.202): repay, renew or hold.
 * Changed until the maturity payout is put in a run. RENEW / HOLD keep the principal from payout runs (the renewal
 * itself is a new investment with a new agreement and receipt — DV 7.200).
 */
export async function recordMaturityInstruction(db: DbOrTx, actor: Actor, input: unknown): Promise<{ investmentId: string }> {
  assertCan(actor, 'investments.record');
  const inp = parseInput(instructionSchema, input);
  return db.transaction(async (tx) => {
    const [i] = await tx.select().from(investments).where(eq(investments.id, inp.investmentId)).for('update');
    if (!i || !can(actor, 'investments.record', { branchId: i.branchId })) throw new NotFoundError('This investment was not found.');
    if (i.status !== 'CONFIRMED' && i.status !== 'MATURED') throw new ConflictError('Only a running investment takes a maturity instruction.');
    const [last] = await tx.select({ status: investmentScheduleLines.status }).from(investmentScheduleLines)
      .where(and(eq(investmentScheduleLines.investmentId, i.id), sql`${investmentScheduleLines.principalPaise} > 0`));
    if (last && (last.status === 'IN_RUN' || last.status === 'PAID')) throw new ConflictError('The maturity payout is already in a payout run.');
    await tx.update(investments).set({
      maturityInstruction: inp.instruction, maturityInstructionNote: inp.note, maturityInstructionBy: actor.staffId, maturityInstructionAt: new Date(), version: i.version + 1,
    }).where(eq(investments.id, i.id));
    await completeActionItemsByDedupeKey(tx, `investment.askInvestor:${i.id}`, actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'investment.maturity_instruction', entityType: 'investment', entityId: i.id,
      before: { instruction: i.maturityInstruction }, after: { instruction: inp.instruction }, reason: inp.note, ip: actor.ip,
    });
    return { investmentId: i.id };
  });
}

/**
 * For preparePayoutRun: the maturity instruction in force for each investment given (the investor's, else
 * investments.maturity.noInstruction; null when neither is set — the maturity payout is then held until one is).
 */
export async function maturityInstructions(db: DbOrTx, investmentIds: string[]): Promise<Map<string, MaturityInstruction | null>> {
  if (investmentIds.length === 0) return new Map();
  const rule = await getSetting(db, 'investments.maturity');
  const rows = await db.select({ id: investments.id, instruction: investments.maturityInstruction }).from(investments).where(inArray(investments.id, investmentIds));
  return new Map(rows.map((r) => [r.id, (r.instruction as MaturityInstruction | null) ?? rule?.noInstruction ?? null]));
}

// ------------------------------------------------------------------------------------------------------------ death

const deathSchema = z.object({ investorId: uuid, diedOn: isoDate, note: z.string().trim().min(3, 'Write a few words').max(1000), certificateFileKey: z.string() }).strict();

/**
 * investors.hold — an investor's death is recorded with the date and the death certificate (an investor file). Never
 * undone (DB). A DEATH hold stops every payout; an MD is asked to take the nominee's claim with the documents
 * investments.onDeath lists. Refused until investments.onDeath is set.
 */
export async function markInvestorDeath(db: DbOrTx, actor: Actor, input: unknown): Promise<{ investorId: string; holdId: string }> {
  assertCan(actor, 'investors.hold');
  const inp = parseInput(deathSchema, input);
  if (inp.diedOn > istToday()) throw new ValidationError('Not a future date.', { diedOn: 'Not in the future' });
  const onDeath = await getRequiredSetting(db, 'investments.onDeath');
  return db.transaction(async (tx) => {
    const v = await lockInvestor(tx, actor, inp.investorId, 'investors.hold');
    if (v.status === 'DECEASED') throw new ConflictError('This investor\'s death is already recorded.');
    if (INVESTOR_FILE_KEY.exec(inp.certificateFileKey)?.[1] !== v.id) throw new ValidationError('Upload the death certificate again (the file does not belong to this investor).', { certificateFileKey: 'Upload the certificate' });
    await tx.update(investors).set({ status: 'DECEASED', diedOn: inp.diedOn, version: v.version + 1 }).where(eq(investors.id, v.id));
    const [open] = await tx.select({ id: investorHolds.id }).from(investorHolds).where(and(eq(investorHolds.investorId, v.id), eq(investorHolds.kind, 'DEATH'), isNull(investorHolds.clearedAt)));
    let holdId = open?.id;
    if (!holdId) {
      const [h] = await tx.insert(investorHolds).values({ investorId: v.id, kind: 'DEATH', note: `Died on ${inp.diedOn}. ${inp.note} (certificate ${inp.certificateFileKey})`, placedBy: actor.staffId })
        .returning({ id: investorHolds.id });
      holdId = h!.id;
    }
    await createActionItem(tx, {
      kind: 'funding.investorDeath', assigneeRole: 'MD', branchId: v.branchId, entityType: 'investor', entityId: v.id, href: `/investors/${v.id}`,
      params: { name: v.fullName, ref: v.ref, date: inp.diedOn, nominee: v.nomineeName ?? '—' }, dedupeKey: `investor.death:${v.id}`,
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'investor.death_recorded', entityType: 'investor', entityId: v.id, before: { status: v.status },
      after: { status: 'DECEASED', diedOn: inp.diedOn, interest: onDeath.interest, certificateFileKey: inp.certificateFileKey }, reason: inp.note, ip: actor.ip,
    });
    return { investorId: v.id, holdId };
  });
}

// ------------------------------------------------------------------------------------------------------- statements

export interface InvestorStatement {
  investor: { id: string; ref: string; fullName: string; phone: string; whatsappConsent: boolean; panLast4: string | null };
  from: string; to: string;
  payouts: { investmentRef: string; payDate: string; paidOn: string; interestPaise: bigint; principalPaise: bigint; tdsPaise: bigint; netPaise: bigint; paymentRef: string }[];
  totals: { interestPaise: bigint; principalPaise: bigint; tdsPaise: bigint; netPaise: bigint };
  running: { ref: string; amountPaise: bigint; rateBpsPerYear: number; frequency: string; startDate: string | null; maturityDate: string | null; status: string; nextPayDate: string | null }[];
}

/** investors.view — the investor's statement for a period (payouts paid in it, by date paid) and what runs now. */
export async function investorStatement(db: DbOrTx, actor: Actor, input: { investorId: string; from: string; to: string }): Promise<InvestorStatement> {
  assertCan(actor, 'investors.view');
  const inp = parseInput(z.object({ investorId: uuid, from: isoDate, to: isoDate }).strict(), input);
  if (inp.from > inp.to) throw new ValidationError('The period starts after it ends.', { from: 'Before the end' });
  const [v] = await db.select().from(investors).where(eq(investors.id, inp.investorId));
  if (!v || !can(actor, 'investors.view', { branchId: v.branchId })) throw new NotFoundError('This investor was not found.');
  const payouts = await db.select({
    investmentRef: investments.ref, payDate: investorPayouts.payDate, paidOn: investorPayouts.paidOn, interestPaise: investorPayouts.interestPaise,
    principalPaise: investorPayouts.principalPaise, tdsPaise: investorPayouts.tdsPaise, netPaise: investorPayouts.netPaise, paymentRef: investorPayouts.paymentRef,
  }).from(investorPayouts).innerJoin(investments, eq(investments.id, investorPayouts.investmentId))
    .where(and(eq(investorPayouts.investorId, v.id), eq(investorPayouts.status, 'PAID'), gte(investorPayouts.paidOn, inp.from), lte(investorPayouts.paidOn, inp.to)))
    .orderBy(asc(investorPayouts.paidOn), asc(investments.ref));
  const running = await db.select({
    ref: investments.ref, amountPaise: investments.amountPaise, rateBpsPerYear: investments.rateBpsPerYear, frequency: investments.frequency, startDate: investments.startDate,
    maturityDate: investments.maturityDate, status: investments.status,
    nextPayDate: sql<string | null>`(SELECT min(l.pay_date)::text FROM investment_schedule_lines l WHERE l.investment_id = "investments"."id" AND l.status <> 'PAID')`,
  }).from(investments).where(and(eq(investments.investorId, v.id), inArray(investments.status, ['CONFIRMED', 'MATURED']))).orderBy(asc(investments.ref));
  const sum = (k: 'interestPaise' | 'principalPaise' | 'tdsPaise' | 'netPaise') => payouts.reduce((s, p) => s + p[k], 0n);
  return {
    investor: { id: v.id, ref: v.ref, fullName: v.fullName, phone: v.phone, whatsappConsent: v.whatsappConsentAt !== null, panLast4: v.panLast4 },
    from: inp.from, to: inp.to,
    payouts: payouts.map((p) => ({ ...p, paidOn: p.paidOn!, paymentRef: p.paymentRef! })),
    totals: { interestPaise: sum('interestPaise'), principalPaise: sum('principalPaise'), tdsPaise: sum('tdsPaise'), netPaise: sum('netPaise') },
    running,
  };
}

/** The statement periods offered: the current and last quarter (Apr–Jun …), and the current and last financial year. */
export function statementPeriods(today: string = istToday()): { key: string; from: string; to: string }[] {
  const fy = financialYearStart(today);
  const prevFy = `${Number(fy.slice(0, 4)) - 1}-04-01`;
  const m = Number(today.slice(5, 7)); const y = Number(today.slice(0, 4));
  const qStartMonth = [1, 4, 7, 10].filter((q) => q <= m).at(-1)!;
  const qFrom = `${y}-${String(qStartMonth).padStart(2, '0')}-01`;
  const prevQFrom = qStartMonth === 1 ? `${y - 1}-10-01` : `${y}-${String(qStartMonth - 3).padStart(2, '0')}-01`;
  return [
    { key: 'thisQuarter', from: qFrom, to: today },
    { key: 'lastQuarter', from: prevQFrom, to: addDays(qFrom, -1) },
    { key: 'thisYear', from: fy, to: today },
    { key: 'lastYear', from: prevFy, to: addDays(fy, -1) },
  ];
}
