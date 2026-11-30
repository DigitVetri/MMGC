// Stage 3a integration (G): the data the end-to-end gold-loan journey starts from — what an MD and Stage 2 would have
// set up: a registered customer with a bank account in the vault, today's approved 916 rate, two bookable gold
// schemes under a concern of the journey's own (switched off again afterwards), the required settings, the bank account
// money is paid from. Every run uses fresh codes and a fresh customer, so reruns and other specs never collide.
import { randomInt, randomUUID } from 'node:crypto';
import {
  and, branches, concerns, createDb, customers, desc, eq, goldRates, inArray, schemeVersions, schemes, settings, staff, type Db,
} from '@mmgc/db';
import { TEST_SCHEME_CONFIG_V2 } from '@mmgc/db/testing';
import { todayIST } from '@mmgc/domain';
import { E2E_DATABASE_URL, E2E_ENCRYPTION_KEY, E2E_LOOKUP_KEY } from './env';
import { E2E } from './fixtures';
import { ensureFinalAgreement } from './agreement-seed';

// Letters only: loan.series names concerns by a 2–6 letter code.
const CONCERN = { code: 'JRNY', name: 'E2E journey' };

export interface JourneySeed {
  run: string;
  cid: string;
  customerId: string;
  customerName: string;
  /** "Gold Prime …" lends more per gram than "Gold Value …": the two schemes the journey chooses between. */
  schemeHigh: { id: string; name: string };
  schemeLow: { id: string; name: string };
}

const staffOf = async (db: Db, mobile: string) => (await db.select().from(staff).where(eq(staff.mobile, mobile)))[0]!;

/** Saves a setting only when no MD has (settings are append-only: a value another spec saved is kept). */
async function ensureSetting(db: Db, key: string, value: unknown, by: string): Promise<void> {
  const [cur] = await db.select().from(settings).where(eq(settings.key, key)).orderBy(desc(settings.version)).limit(1);
  if (cur && cur.value !== null) return;
  await db.insert(settings).values({ key, version: (cur?.version ?? 0) + 1, value, createdBy: by });
}

export async function seedJourney(): Promise<JourneySeed> {
  process.env.APP_ENCRYPTION_KEY ??= E2E_ENCRYPTION_KEY;
  process.env.APP_LOOKUP_KEY ??= E2E_LOOKUP_KEY;
  const { storeKycSecret } = await import('@mmgc/customers');
  const { ensureAccount, ensureBranchCashAccount } = await import('@mmgc/ledger');
  const run = randomUUID().replace(/[^A-Z0-9]/gi, '').slice(0, 6).toUpperCase();
  const { db, pool } = createDb(E2E_DATABASE_URL, { max: 2 });
  try {
    const md = await staffOf(db, E2E.md1.mobile);
    const ops = await staffOf(db, E2E.operations.mobile);
    const [ho] = await db.select().from(branches).where(eq(branches.code, 'HO'));
    // Required settings with no default — an MD's choices; test values (not MMGC rules).
    await ensureSetting(db, 'appraisal.maxRateAgeDays', 3, md.id);
    // Final review M7: the scheme-choice reason step must run every time, so the rule is pinned (a new version when
    // another spec saved a different one; appraisal.spec reads whatever rule is current).
    const [rule] = await db.select().from(settings).where(eq(settings.key, 'appraisal.bestFitRule')).orderBy(desc(settings.version)).limit(1);
    if (rule?.value !== 'HIGHEST_ELIGIBLE_AMOUNT') {
      await db.insert(settings).values({ key: 'appraisal.bestFitRule', version: (rule?.version ?? 0) + 1, value: 'HIGHEST_ELIGIBLE_AMOUNT', createdBy: md.id });
    }
    await ensureFinalAgreement(db, md.id); // decision Q4: booking needs a FINAL agreement
    await ensureSetting(db, 'loan.series', [{ concernCode: CONCERN.code, loanType: 'GOLD', prefix: 'EJ', nextNumber: 1, padding: 5 }], md.id);
    const [series] = await db.select().from(settings).where(eq(settings.key, 'loan.series')).orderBy(desc(settings.version)).limit(1);
    const list = (series?.value ?? []) as { concernCode: string }[];
    if (!list.some((s) => s.concernCode === CONCERN.code)) {
      await db.insert(settings).values({
        key: 'loan.series', version: series!.version + 1, createdBy: md.id,
        value: [...list, { concernCode: CONCERN.code, loanType: 'GOLD', prefix: 'EJ', nextNumber: 1, padding: 5 }],
      });
    }

    await db.insert(concerns).values({ ...CONCERN, active: true }).onConflictDoNothing();
    await db.update(concerns).set({ active: true }).where(eq(concerns.code, CONCERN.code));
    const [concern] = await db.select().from(concerns).where(eq(concerns.code, CONCERN.code));
    const scheme = async (code: string, name: string, perGramPaise: string) => {
      const [s] = await db.insert(schemes).values({ code, name, concernId: concern!.id, loanType: 'GOLD' }).returning();
      await db.insert(schemeVersions).values({ schemeId: s!.id, version: 1, config: { ...TEST_SCHEME_CONFIG_V2, loanPerGramPaise: { '916': perGramPaise } } });
      return { id: s!.id, name };
    };
    const schemeHigh = await scheme(`EJH${run}`, `Gold Prime ${run}`, '500000');
    const schemeLow = await scheme(`EJL${run}`, `Gold Value ${run}`, '400000');

    // Today's approved 916 rate (₹7,200/g), unless an MD already approved one today.
    const today = todayIST();
    const [rate] = await db.select({ id: goldRates.id }).from(goldRates)
      .where(and(eq(goldRates.rateDate, today), eq(goldRates.purity, 916), eq(goldRates.status, 'APPROVED'))).limit(1);
    if (!rate) {
      await db.insert(goldRates).values({
        rateDate: today, purity: 916, ratePaisePerGram: 720_000n, status: 'APPROVED', decidedBy: md.id, decidedAt: new Date(), // proposer ≠ decider
      });
    }

    // A Stage 2 customer: registered, English letters, a verified-looking record (no risk flags), a bank account in the vault.
    const cid = `CID${randomInt(10_000_000, 99_999_999)}`;
    const customerName = `Journey Customer ${run}`;
    const [c] = await db.insert(customers).values({
      cid, branchId: ho!.id, fullName: customerName, nameNormalised: customerName.toLowerCase(), preferredLanguage: 'en',
      address: '4 Temple Street, Coimbatore', pincode: '641001',
    }).returning();
    const opsActor = { staffId: ops.id, roles: ['OPERATIONS' as const], branchId: ho!.id, ip: null };
    await storeKycSecret(db, opsActor, { customerId: c!.id, kind: 'BANK_ACCOUNT', value: `50100${randomInt(100_000, 999_999)}`, ifsc: 'HDFC0001234', bankName: 'HDFC Bank' });

    await ensureBranchCashAccount(db, ho!.id);
    await ensureAccount(db, { code: 'BANK:E2EJOURNEY', name: 'Journey current account', type: 'ASSET', kind: 'BANK', bankName: 'IOB', bankAccountLast4: '4455' });
    return { run, cid, customerId: c!.id, customerName, schemeHigh, schemeLow };
  } finally {
    await pool.end();
  }
}

/** Switches the run's schemes and the journey concern off again (other specs never see them as candidates). */
export async function retireJourney(seed: JourneySeed | undefined): Promise<void> {
  if (!seed) return;
  const { db, pool } = createDb(E2E_DATABASE_URL, { max: 1 });
  try {
    await db.update(schemes).set({ active: false }).where(inArray(schemes.id, [seed.schemeHigh.id, seed.schemeLow.id]));
    await db.update(concerns).set({ active: false }).where(eq(concerns.code, CONCERN.code));
  } finally {
    await pool.end();
  }
}

/** A second completed appraisal of the customer (for "resubmit on another appraisal"), pinned to today's rate. */
export async function seedSecondAppraisal(seed: JourneySeed): Promise<string> {
  const { appraisalGoldRates, appraisals, jewels } = await import('@mmgc/db');
  const { db, pool } = createDb(E2E_DATABASE_URL, { max: 1 });
  try {
    const appraiser = await staffOf(db, E2E.viewAppraiser.mobile);
    const [ho] = await db.select().from(branches).where(eq(branches.code, 'HO'));
    const today = todayIST();
    const [rate] = await db.select({ id: goldRates.id }).from(goldRates)
      .where(and(eq(goldRates.rateDate, today), eq(goldRates.purity, 916), eq(goldRates.status, 'APPROVED')))
      .orderBy(desc(goldRates.decidedAt), desc(goldRates.proposedAt), desc(goldRates.id)).limit(1);
    const [a] = await db.insert(appraisals).values({ customerId: seed.customerId, branchId: ho!.id, appraiserStaffId: appraiser.id }).returning();
    await db.insert(jewels).values({
      appraisalId: a!.id, lineNo: 1, description: 'Bangle', category: 'BANGLE', grossMg: 15_000, stoneMg: 0, netMg: 15_000, testedPurityPpt: 916,
      purityPpt: 916, testMethod: 'XRF', createdBy: appraiser.id, photoKeys: [`vault/appraisals/${a!.id}/jewels/x/1.png`],
    });
    await db.insert(appraisalGoldRates).values({ appraisalId: a!.id, purity: 916, goldRateId: rate!.id });
    const offer = (s: { id: string; name: string }, code: string, eligiblePaise: string) => ({
      schemeId: s.id, schemeVersion: 1, code, name: s.name, eligible: true, reasons: [], eligiblePaise, ltvBps: 6944, maxLtvBps: 7500,
      rateBps: TEST_SCHEME_CONFIG_V2.rateBps, interestBasis: 'MONTHLY_RATE',
    });
    await db.update(appraisals).set({
      status: 'COMPLETED', completedAt: new Date(), rateDate: today, totalNetMg: 15_000, metalValuePaise: 10_800_000n,
      valuation: { rateDate: today, byPurity: [{ purityPpt: 916, netMg: 15_000, goldRateId: rate!.id, ratePaisePerGram: '720000', valuePaise: '10800000' }], totalNetMg: 15_000, metalValuePaise: '10800000' },
      eligibility: {
        schemes: [offer(seed.schemeHigh, `EJH${seed.run}`, '7500000'), offer(seed.schemeLow, `EJL${seed.run}`, '6000000')],
        bestFitRule: null, bestFit: null,
      },
    }).where(eq(appraisals.id, a!.id));
    return a!.id;
  } finally {
    await pool.end();
  }
}
