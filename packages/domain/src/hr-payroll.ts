// Stage 9 · D — payroll (PDF §14 "Salary structures; PF, ESI, professional tax and TDS; monthly payroll run with
// approvals; payslips"; diagram "Payroll · 3 sources, 1 monthly run"). One pure line calculation, used for every person.
import { z } from 'zod';

const PAISE = z.string().regex(/^\d{1,13}$/, 'Enter an amount.');
const BPS = z.number().int().min(0).max(10_000);

/** payroll.components (REQUIRED, MMGC's salary heads): which count as PF wages and ESI wages. */
export const payrollComponentsSchema = z.object({
  components: z.array(z.object({
    code: z.string().trim().regex(/^[A-Z][A-Z0-9_]{1,15}$/, 'Use capital letters, like BASIC.'), name: z.string().trim().min(2).max(40), pfWage: z.boolean(), esiWage: z.boolean(),
  }).strict()).min(1).max(20),
}).strict().refine((v) => new Set(v.components.map((c) => c.code)).size === v.components.length, 'Each component needs its own code.');
export type PayrollComponents = z.infer<typeof payrollComponentsSchema>;

/** payroll.dayPay (REQUIRED, MMGC's rule): the days a month's pay is divided by for unpaid days; which leave types are
 *  unpaid; how the net pay is rounded. */
export const payrollDayPaySchema = z.object({
  divisor: z.enum(['CALENDAR', 'FIXED_26', 'FIXED_30']), unpaidLeaveTypes: z.array(z.string()).max(12), roundNetTo: z.enum(['PAISA', 'RUPEE']),
}).strict();
export type PayrollDayPay = z.infer<typeof payrollDayPaySchema>;

const ROUND = z.enum(['NEAREST_RUPEE', 'UP_RUPEE', 'PAISA']);
/** payroll.statutory (REQUIRED, the CA's rates): PF, ESI and professional tax; null = not applicable to MMGC. */
export const payrollStatutorySchema = z.object({
  pf: z.object({ employeeBps: BPS, employerBps: BPS, wageCeilingPaise: PAISE.nullable(), rounding: ROUND }).strict().nullable(),
  esi: z.object({ employeeBps: BPS, employerBps: BPS, grossCeilingPaise: PAISE, rounding: ROUND }).strict().nullable(),
  pt: z.object({ slabs: z.array(z.object({ grossAbovePaise: PAISE, monthlyPaise: PAISE }).strict()).min(1).max(20) }).strict().nullable(),
  caNote: z.string().trim().min(3).max(500),
}).strict();
export type PayrollStatutory = z.infer<typeof payrollStatutorySchema>;

/** EARNING adds to gross (PT counts it); DEDUCTION reduces net; REIMBURSEMENT (approved expense claims) adds to net only. */
export interface PayrollAdjustment { kind: 'EARNING' | 'DEDUCTION' | 'REIMBURSEMENT'; label: string; paise: bigint }
export interface PayrollLineResult {
  monthlyGross: bigint; earned: Record<string, bigint>; earnedGross: bigint; unpaidDays: number; divisorDays: number;
  pfEmployee: bigint; pfEmployer: bigint; esiEmployee: bigint; esiEmployer: bigint; pt: bigint; otherDeductions: bigint; totalDeductions: bigint; reimbursements: bigint;
  roundOff: bigint; net: bigint; explain: string[];
}

const round = (p: bigint, how: 'NEAREST_RUPEE' | 'UP_RUPEE' | 'PAISA') =>
  how === 'PAISA' ? p : how === 'UP_RUPEE' ? ((p + 99n) / 100n) * 100n : ((p + 50n) / 100n) * 100n;
/** a × bps / 10000, to the paisa (half up). */
const pct = (a: bigint, bps: number) => (a * BigInt(bps) + 5_000n) / 10_000n;
const rs = (p: bigint) => `₹${(Number(p) / 100).toFixed(2)}`;

/**
 * One person's month. `unpaidUnits` are half days (absent days, unpaid leave, days before joining). Each component is cut
 * by component × unpaid days ÷ divisor days (never below zero); PF on the earned PF wages (to the ceiling, if any); ESI on
 * the earned ESI wages when the full monthly gross is within the ESI ceiling; PT from the slab the earned gross falls in;
 * net = earned gross + earning adjustments − deductions, then rounded per payroll.dayPay.
 */
export function computePayrollLine(input: {
  components: Readonly<Record<string, bigint>>; defs: PayrollComponents; daysInMonth: number; unpaidUnits: number; dayPay: PayrollDayPay; statutory: PayrollStatutory;
  adjustments?: readonly PayrollAdjustment[];
}): PayrollLineResult {
  const explain: string[] = [];
  const divisorDays = input.dayPay.divisor === 'CALENDAR' ? input.daysInMonth : input.dayPay.divisor === 'FIXED_26' ? 26 : 30;
  const unpaidHalves = BigInt(Math.min(input.unpaidUnits, divisorDays * 2));
  const earned: Record<string, bigint> = {};
  let monthlyGross = 0n; let earnedGross = 0n; let pfWage = 0n; let esiWage = 0n;
  for (const d of input.defs.components) {
    const full = input.components[d.code] ?? 0n;
    if (full === 0n) continue;
    const cut = (full * unpaidHalves + BigInt(divisorDays)) / BigInt(divisorDays * 2); // half up
    const e = full > cut ? full - cut : 0n;
    earned[d.code] = e; monthlyGross += full; earnedGross += e;
    if (d.pfWage) pfWage += e;
    if (d.esiWage) esiWage += e;
  }
  const unpaidDays = Number(unpaidHalves) / 2;
  if (unpaidHalves > 0n) explain.push(`${unpaidDays} unpaid days ÷ ${divisorDays}: gross ${rs(monthlyGross)} → ${rs(earnedGross)}`);
  const adj = input.adjustments ?? [];
  const extraEarn = adj.filter((a) => a.kind === 'EARNING').reduce((s, a) => s + a.paise, 0n);
  const otherDeductions = adj.filter((a) => a.kind === 'DEDUCTION').reduce((s, a) => s + a.paise, 0n);
  const reimbursements = adj.filter((a) => a.kind === 'REIMBURSEMENT').reduce((s, a) => s + a.paise, 0n);
  earnedGross += extraEarn;
  const { pf, esi, pt } = input.statutory;
  let pfEmployee = 0n; let pfEmployer = 0n;
  if (pf && pfWage > 0n) {
    const base = pf.wageCeilingPaise !== null && pfWage > BigInt(pf.wageCeilingPaise) ? BigInt(pf.wageCeilingPaise) : pfWage;
    pfEmployee = round(pct(base, pf.employeeBps), pf.rounding); pfEmployer = round(pct(base, pf.employerBps), pf.rounding);
    explain.push(`PF on ${rs(base)}: ${rs(pfEmployee)} (employer ${rs(pfEmployer)})`);
  }
  let esiEmployee = 0n; let esiEmployer = 0n;
  if (esi && esiWage > 0n && monthlyGross <= BigInt(esi.grossCeilingPaise)) {
    esiEmployee = round(pct(esiWage, esi.employeeBps), esi.rounding); esiEmployer = round(pct(esiWage, esi.employerBps), esi.rounding);
    explain.push(`ESI on ${rs(esiWage)}: ${rs(esiEmployee)} (employer ${rs(esiEmployer)})`);
  }
  let ptAmt = 0n;
  if (pt) {
    const slab = [...pt.slabs].sort((a, b) => Number(BigInt(b.grossAbovePaise) - BigInt(a.grossAbovePaise))).find((s) => earnedGross > BigInt(s.grossAbovePaise));
    ptAmt = slab ? BigInt(slab.monthlyPaise) : 0n;
    if (ptAmt) explain.push(`Professional tax ${rs(ptAmt)}`);
  }
  for (const a of adj) explain.push(`${a.kind === 'DEDUCTION' ? '−' : '+'} ${a.label} ${rs(a.paise)}`);
  const totalDeductions = pfEmployee + esiEmployee + ptAmt + otherDeductions;
  const raw = earnedGross - totalDeductions + reimbursements;
  const net = input.dayPay.roundNetTo === 'RUPEE' ? ((raw + 50n) / 100n) * 100n : raw;
  return { monthlyGross, earned, earnedGross, unpaidDays, divisorDays, pfEmployee, pfEmployer, esiEmployee, esiEmployer, pt: ptAmt, otherDeductions, totalDeductions, reimbursements, roundOff: net - raw, net, explain };
}
