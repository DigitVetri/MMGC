// Track A: the counter split under every allocation order a scheme may hold (the order is a scheme field; MMGC's
// provisional rule 1.1 is interest → penal → principal), and the sum rule Σ split = amount − excess over a sweep of
// amounts. Quotes only (read-only), against the real database and the servicing engine.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_SCHEME_CONFIG_V2_MMGC, createTestDb, insertTestScheme, type TestDb } from '@mmgc/db/testing';
import { PAYMENT_MESSAGES, quotePayment } from './payments';
import { bookedLoan, setupPaymentsWorld, type PaymentsWorld } from './test-support/payments-world';

let t: TestDb;
let w: PaymentsWorld;
beforeAll(async () => {
  t = await createTestDb();
  w = await setupPaymentsWorld(t.db);
});
afterAll(async () => { await t.drop(); });

type Bucket = 'INTEREST' | 'PENAL' | 'PRINCIPAL';
const ORDERS: Bucket[][] = [
  ['INTEREST', 'PENAL', 'PRINCIPAL'], ['INTEREST', 'PRINCIPAL', 'PENAL'], ['PENAL', 'INTEREST', 'PRINCIPAL'],
  ['PENAL', 'PRINCIPAL', 'INTEREST'], ['PRINCIPAL', 'INTEREST', 'PENAL'], ['PRINCIPAL', 'PENAL', 'INTEREST'],
];

describe('allocation order (a scheme field)', () => {
  it.each(ORDERS)('%s → %s → %s: each bucket is filled in that order before the next gets a paisa', async (...order) => {
    const scheme = await insertTestScheme(t.db, w.concernId, { ...TEST_SCHEME_CONFIG_V2_MMGC, allocationOrder: order });
    // 75 days: two interest dues on the loan day, the first one overdue past its 7-day grace → penal is due too.
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 75, scheme });
    const probe = await quotePayment(t.db, w.ops.actor, { loanId, amountPaise: '100' });
    const due = (b: Bucket) => probe.dues.outstanding.find((x) => x.bucket === b)?.paise ?? 0n;
    expect(due('INTEREST')).toBeGreaterThan(0n);
    expect(due('PENAL')).toBeGreaterThan(0n);
    // Worked example: pay all of the first bucket, all of the second, and ₹1 of the third — whatever the order.
    const amount = due(order[0]!) + due(order[1]!) + 100n;
    const q = await quotePayment(t.db, w.ops.actor, { loanId, amountPaise: amount.toString() });
    const line = (b: Bucket) => q.plan.lines.find((x) => x.bucket === b)?.paise ?? 0n;
    expect(line(order[0]!)).toBe(due(order[0]!));
    expect(line(order[1]!)).toBe(due(order[1]!));
    expect(line(order[2]!)).toBe(100n);
    expect(q.plan.excessPaise).toBe(0n);
    // One paisa short of the first bucket: nothing reaches the other two.
    const short = await quotePayment(t.db, w.ops.actor, { loanId, amountPaise: (due(order[0]!) - 1n).toString() });
    expect(short.plan.lines.find((x) => x.bucket === order[0])?.paise).toBe(due(order[0]!) - 1n);
    expect((short.plan.lines.find((x) => x.bucket === order[1])?.paise ?? 0n) + (short.plan.lines.find((x) => x.bucket === order[2])?.paise ?? 0n)).toBe(0n);
  });
});

describe('Σ split = amount − excess (sweep of amounts, scheme order interest → penal → principal)', () => {
  it('holds for every amount from 1 paisa up to just below the payoff; the payoff itself is closing (AM-17), above it the customer chooses', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 75 });
    const probe = await quotePayment(t.db, w.ops.actor, { loanId, amountPaise: '100' });
    const total = probe.dues.totalOutstandingPaise;
    const amounts = new Set<bigint>([1n, 99n, 100n, 12_345n, total / 3n, total / 2n, total - 1n]);
    for (let i = 1n; i <= 30n; i++) amounts.add((total * i) / 31n + i);
    for (const a of [...amounts].filter((x) => x > 0n && x < total)) {
      const q = await quotePayment(t.db, w.ops.actor, { loanId, amountPaise: a.toString() });
      const sum = q.plan.lines.reduce((s, l) => s + l.paise, 0n);
      expect(sum, `amount ${a}`).toBe(a - q.plan.excessPaise);
      expect(q.plan.excessPaise, `amount ${a}`).toBe(0n);
      expect(q.plan.lines.every((l) => l.paise >= 0n)).toBe(true);
      expect(q.plan.explain.includes(PAYMENT_MESSAGES.fullPayoff)).toBe(false);
      expect(q.paysOff).toBe(false); // P-M17: the flag the screen reads
    }
    // Exactly the payoff: the quote says it is a closing, not an ordinary payment.
    const payoff = await quotePayment(t.db, w.ops.actor, { loanId, amountPaise: total.toString() });
    expect(payoff.plan.explain).toContain(PAYMENT_MESSAGES.fullPayoff);
    expect(payoff.paysOff).toBe(true); // P-M17: the flag the screen reads
    // Above the payoff without the customer's choice: no split, the excess and the plain question (MMGC 1.2).
    const over = await quotePayment(t.db, w.ops.actor, { loanId, amountPaise: (total + 50_000n).toString() });
    expect(over.plan.lines).toEqual([]);
    expect(over.plan.excessPaise).toBe(50_000n);
  });
});
