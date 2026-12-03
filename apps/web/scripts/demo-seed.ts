/**
 * Sample data for viewing the finished stages (branch demo-live). Fills a FRESH, migrated database with made-up data for the client
 * presentation, through the real Stage 1–4 services (3b servicing included) (the same functions the screens call): organisation, staff,
 * settings, gold rates, schemes, agreement wording, the imported loan book, and gold loans at every step.
 *
 *   set -a; . ../../.env; set +a
 *   DATABASE_URL=postgres://mmgc:mmgc@localhost:55432/mmgc_demo pnpm exec tsx scripts/demo-seed.ts
 *
 * Optional: DEMO_PIN (6 digits, default below) — the sign-in PIN of every demo staff member.
 * Every person, phone, Aadhaar, account number and amount here is made up. The business rules saved as settings and
 * scheme terms are DEMO VALUES for the presentation, not MMGC's rules (MMGC's MDs choose those).
 */
import { execFileSync } from 'node:child_process';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import sharp from 'sharp';
import { branches, concerns, count, customerChecklistItems, createDb, customers, desc, documents, documentTemplateVersions, and, eq, requests, staff, staffRoles, takeovers, ledgerAccounts, takeoverLenderLoans, lenderPaymentAccounts, loans, ne } from '@mmgc/db';
import { LTV_BAND_PRESETS, accountCode, addDays, todayIST, type Department, type Role } from '@mmgc/domain';
import { addHoliday, assignCustomers, buildMorningList, buildReminders, logFollowUp, openRecoveryCase, recordRecoveryStep, runRevaluation } from '@mmgc/collection';
import {
  createBranch, createConcern, createStaff, encryptSecret, ensureBucket, filesBucket, putObject, hashPin, newTotpSecret, recordAudit, s3FromEnv,
  newDeviceId, totpUri, updateSetting, getSetting, validateNewPin, type Actor,
} from '@mmgc/platform';
import { STAGE3B_TEST_SETTINGS, STAGE5_TEST_CHECKLISTS, saveStage5TestSettings } from '@mmgc/platform/testing';
import { FakeAiProvider } from '@mmgc/ai';
import {
  addLender, addLenderLoan, approveLender, confirmReceipt, recordEnquiry, recordLenderAccount, startTakeover, storeLenderAccountProof, storeReceipt,
  submitTakeover, verifyLenderAccount, decideTakeoverLines, prepareLenderPayout, uploadLenderPayoutProof, checkLenderPayout,
  recordLenderConfirmation, startCollection, storeCollectionPhoto, recordCollection, startReappraisal, convertToLoan, confirmConversion,
  startFunding, recordCommitment, recordFundingRepayment, storeFundingProof, recordOpeningTakeover,
} from '@mmgc/takeovers';
import { createLocation, receiveHandover, startHandover, uploadCustodyPhoto } from '@mmgc/custody';
import {
  attachPayoutProof,
  addJewel, addJewelPhoto, checkPayout, completeAppraisal, createScheme, decideGoldRate, generateLoanDocuments, preparePayout,
  assignImportedScheme, closeLoan, expectedSplitOf, proposeGoldRate, quoteClosing, quotePayment, quoteTopUp, requestAppraisal, requestTopUp, submitGoldLoanRequest,
  takeAppraisal, takePayment, uploadPayoutProof, goldLoanDues, requestWaiver,
} from '@mmgc/lending';
import { decideStep } from '@mmgc/workflow';
import {
  addInstitutionBranch, addIpmMemberAccount, applyIpmMemberChange, approveInstitution, createIpmMember, decideRateCard, flagInstitution, proposeInstitution,
  proposeRateCard, raiseIpmMemberChange, setIpmMemberFiles, storeIpmMemberFile, verifyIpmMemberAccount, verifyIpmMemberKyc,
} from '@mmgc/funding';
import { addTemplateVersion } from '@mmgc/pdf';
import QRCode from 'qrcode';
import { addBankAccount, post, postPendingOpeningBalances } from '@mmgc/ledger';
import { registerCustomer, storeKycSecret } from '@mmgc/customers';
import { acceptImport, commitImport, confirmImportMapping, createImportBatch, listImportIssues, runImportChecks } from '@mmgc/imports';
import { buildXlsx, fakeAadhaar } from '@mmgc/imports/testing';
import { BOOK_SCHEMES, BRANCHES, CONCERNS, LOANS, STAFF } from './demo-sample';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('Set DATABASE_URL to the demo database (owner connection), e.g. postgres://mmgc:mmgc@localhost:55432/mmgc_demo');
for (const k of ['APP_ENCRYPTION_KEY', 'APP_LOOKUP_KEY', 'S3_ENDPOINT', 'S3_BUCKET_FILES']) {
  if (!process.env[k]) throw new Error(`${k} is not set. Load the repo's .env first: set -a; . ../../.env; set +a`);
}
const PIN = process.env.DEMO_PIN ?? '258036';

/**
 * The presenter's sign-in file: local and git-ignored (.superpowers/ is in .gitignore) in the main checkout.
 * DEMO_LOGIN_FILE overrides the path.
 */
const LOGIN_FILE = process.env.DEMO_LOGIN_FILE ?? join((() => {
  try {
    return dirname(execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim());
  } catch {
    return resolve(process.cwd(), '../..');
  }
})(), '.superpowers/sdd/demo/presenter-login.md');
/**
 * A re-seed keeps each person's 2-step secret from the previous sign-in file, so the accounts already in the
 * authenticator app keep working. DEMO_NEW_SECRETS=1 makes new ones.
 */
const PREVIOUS = process.env.DEMO_NEW_SECRETS === '1' || !existsSync(LOGIN_FILE) ? '' : readFileSync(LOGIN_FILE, 'utf8');
const keptSecret = (name: string): string | null => {
  const at = PREVIOUS.indexOf(`\n${name} — `);
  if (at < 0) return null;
  return /\n {2}2-step secret[^:]*: ([A-Z2-7]{16,})/.exec(PREVIOUS.slice(at, at + 400))?.[1] ?? null;
};
if (validateNewPin(PIN)) throw new Error(`DEMO_PIN: ${validateNewPin(PIN)}`);

const { db, pool } = createDb(url, { max: 4 });
const step = (s: string) => console.log(`• ${s}`);

// ---------------------------------------------------------------- organisation

/** Branch codes for the sample branches (names exactly as in src/demo/sample.ts). */
const BRANCH_CODE: Record<string, string> = { 'cbe-rs': 'CBRS', 'cbe-gp': 'CBGP', tup: 'TUP', erd: 'ERD' };
const BRANCH_ADDRESS: Record<string, string> = {
  'cbe-rs': '14, D.B. Road, RS Puram, Coimbatore 641002',
  'cbe-gp': '62, Cross Cut Road, Gandhipuram, Coimbatore 641012',
  tup: '9, Kumaran Road, Tiruppur 641601',
  erd: '31, Brough Road, Erode 638001',
};

const ROLE_OF: Record<string, { roles: Role[]; department: Department; head?: boolean; branch?: string }> = {
  MD: { roles: ['MD'], department: 'LEADERSHIP', head: true },
  OH: { roles: ['OH'], department: 'LEADERSHIP' },
  Operations: { roles: ['OPERATIONS'], department: 'OPERATIONS', head: true },
  Appraiser: { roles: ['APPRAISER'], department: 'APPRAISAL', head: true },
  Accounts: { roles: ['ACCOUNTS'], department: 'ACCOUNTS' },
  Locker: { roles: ['LOCKER'], department: 'LOCKER', head: true },
  Compliance: { roles: ['COMPLIANCE'], department: 'COMPLIANCE', head: true },
  Collection: { roles: ['COLLECTION'], department: 'COLLECTION' },
  Banker: { roles: ['BANKER'], department: 'BANKER', head: true },
  'Field runner': { roles: ['FIELD_RUNNER'], department: 'OPERATIONS' },
  'HR & Admin': { roles: ['HR_ADMIN'], department: 'HR_ADMIN', head: true },
  Investment: { roles: ['INVESTMENT'], department: 'INVESTMENT', head: true },
};
/** Branch of each sample staff member (all-branch roles sit at RS Puram, the head office). */
const STAFF_BRANCH: Record<string, string> = { s9: 'cbe-gp', s10: 'tup', s12: 'cbe-gp' };
/** A second appraiser (made up, not in sample.ts): the chain's appraiser check must be someone other than the appraiser of record. */
const EXTRA_APPRAISER = { id: 's15', name: 'R. Sathish', role: 'Appraiser' } as const;
const mobileOf = (id: string) => `90031${String(Number(id.slice(1))).padStart(5, '0')}`;

interface Person { id: string; name: string; mobile: string; roles: Role[]; branchId: string; totpSecret: string | null; actor: Actor }

async function bootstrapMd(): Promise<{ md: Person; hoId: string }> {
  const [{ n }] = (await db.select({ n: count() }).from(staff)) as [{ n: number }];
  if (n > 0) throw new Error('This database already has staff. The demo seed needs a fresh, migrated database (see DEMO.md, step 2).');
  const s1 = STAFF.find((s) => s.role === 'MD')!;
  const rs = BRANCHES.find((b) => b.id === 'cbe-rs')!;
  const pinHash = await hashPin(PIN);
  const totpSecret = keptSecret(s1.name) ?? newTotpSecret();
  // As seed-dev bootstraps an empty database: the head-office branch and the first MD (audited), in one transaction.
  const { mdId, hoId } = await db.transaction(async (tx) => {
    const [ho] = await tx.insert(branches).values({ code: BRANCH_CODE['cbe-rs']!, name: rs.name, address: BRANCH_ADDRESS['cbe-rs']! }).returning();
    const [md] = await tx.insert(staff).values({
      name: s1.name, mobile: mobileOf(s1.id), pinHash, pinIsStarter: false, branchId: ho!.id, department: 'LEADERSHIP', isDepartmentHead: true,
      totpSecretEnc: encryptSecret(totpSecret), totpEnabledAt: new Date(),
    }).returning();
    await tx.insert(staffRoles).values({ staffId: md!.id, role: 'MD' });
    await recordAudit(tx, { actorStaffId: null, action: 'seed.bootstrap', entityType: 'staff', entityId: md!.id });
    return { mdId: md!.id, hoId: ho!.id };
  });
  const actor: Actor = { staffId: mdId, roles: ['MD'], branchId: hoId, ip: null };
  return { md: { id: s1.id, name: s1.name, mobile: mobileOf(s1.id), roles: ['MD'], branchId: hoId, totpSecret, actor }, hoId };
}

async function seedOrganisation() {
  const { md, hoId } = await bootstrapMd();
  const branchIds: Record<string, string> = { 'cbe-rs': hoId };
  for (const b of BRANCHES) {
    if (b.id === 'cbe-rs') continue;
    branchIds[b.id] = (await createBranch(db, md.actor, { code: BRANCH_CODE[b.id], name: b.name, address: BRANCH_ADDRESS[b.id] })).id;
  }
  const concernIds: Record<string, string> = {};
  for (const c of CONCERNS) concernIds[c.code] = (await createConcern(db, md.actor, { code: c.code, name: c.name })).id;

  const people: Record<string, Person> = { [md.id]: md };
  for (const s of [...STAFF.filter((x) => x.role !== 'MD'), EXTRA_APPRAISER]) {
    const r = ROLE_OF[s.role]!;
    const branchId = branchIds[STAFF_BRANCH[s.id] ?? 'cbe-rs']!;
    // The second person of a role is not its department head.
    const head = !!r.head && !Object.values(people).some((p) => p.roles.includes(r.roles[0]!));
    const { staffId } = await createStaff(db, md.actor, {
      name: s.name, mobile: mobileOf(s.id), branchId, department: r.department, isDepartmentHead: head, roles: r.roles,
    });
    // Demo sign-in: everyone gets the one known demo PIN (not a starter PIN), and staff whose role needs 2-step
    // verification get it switched on with a secret printed below (as if they had already set it up).
    const needsTotp = r.roles.some((x) => ['MD', 'OH', 'APPRAISER', 'ACCOUNTS', 'COMPLIANCE', 'IT_ADMIN', 'HR_ADMIN'].includes(x));
    const totpSecret = needsTotp ? (keptSecret(s.name) ?? newTotpSecret()) : null;
    await db.update(staff).set({
      pinHash: await hashPin(PIN), pinIsStarter: false,
      ...(totpSecret ? { totpSecretEnc: encryptSecret(totpSecret), totpEnabledAt: new Date() } : {}),
    }).where(eq(staff.id, staffId));
    people[s.id] = { id: s.id, name: s.name, mobile: mobileOf(s.id), roles: r.roles, branchId, totpSecret, actor: { staffId, roles: r.roles, branchId, ip: null } };
  }
  step(`Organisation: ${BRANCHES.length} branches, ${CONCERNS.length} concerns, ${Object.keys(people).length} staff`);
  return { md, people, branchIds, concernIds };
}

// ---------------------------------------------------------------- settings, rates, schemes, wording, bank accounts

/** Paise as the string the settings and scheme schemas take. */
const P = (rupees: number) => String(Math.round(rupees * 100));

async function seedSettings(md: Actor) {
  // The reason shown in the settings history (visible on screen: plain wording).
  const note = 'Opening configuration';
  // Required settings with no default — each is an MD's choice. Demo values.
  await updateSetting(db, md, 'approval.limits', { ohMaxPaise: P(200_000) }, note);
  await updateSetting(db, md, 'customers.flaggedLoanPolicy', 'WARN', note);
  await updateSetting(db, md, 'documents.uploaderMayVerify', false, note);
  await updateSetting(db, md, 'appraisal.bestFitRule', 'HIGHEST_ELIGIBLE_AMOUNT', note);
  await updateSetting(db, md, 'appraisal.maxRateAgeDays', 1, note);
  // LTV bands (product owner, 1 Dec 2026): Safe below 90%, Watch to 100%, High to 105%, Critical to 110%, High critical above.
  // Stage 6: the PO's five bands (decision 1 Dec).
  await updateSetting(db, md, 'ltv.bands', LTV_BAND_PRESETS.PO_FIVE, note);
  await updateSetting(db, md, 'org.roleDepartments', {
    MD: 'LEADERSHIP', OH: 'LEADERSHIP', OPERATIONS: 'OPERATIONS', APPRAISER: 'APPRAISAL', ACCOUNTS: 'ACCOUNTS', COMPLIANCE: 'COMPLIANCE',
    COLLECTION: 'COLLECTION', LOCKER: 'LOCKER', BANKER: 'BANKER', INVESTMENT: 'INVESTMENT', HR_ADMIN: 'HR_ADMIN', FIELD_RUNNER: 'OPERATIONS',
  }, note);
  // Loan numbers continue the sample book's numbering (GL-AP-1049, GL-GRC-0390 and GL-MAX-0113 are the last imported).
  await updateSetting(db, md, 'loan.series', [
    { concernCode: 'AP', loanType: 'GOLD', prefix: 'GL-AP-', nextNumber: 1050, padding: 4 },
    { concernCode: 'GRC', loanType: 'GOLD', prefix: 'GL-GRC-', nextNumber: 391, padding: 4 },
    { concernCode: 'MAX', loanType: 'GOLD', prefix: 'GL-MAX-', nextNumber: 114, padding: 4 },
  ], note);
  await updateSetting(db, md, 'documents.checklists', [
    {
      requestType: 'REGISTRATION', label: 'Registration',
      items: [
        { code: 'AADHAAR', label: 'Aadhaar', documentType: 'AADHAAR', required: true },
        { code: 'PAN', label: 'PAN card', documentType: 'PAN', required: false },
        { code: 'PHOTO', label: 'Photo', documentType: 'PHOTO', required: true },
        { code: 'PASSBOOK', label: 'Bank passbook or cancelled cheque', documentType: 'PASSBOOK', required: false },
      ],
    },
    {
      requestType: 'GOLD_LOAN', label: 'Gold loan',
      items: [
        { code: 'AADHAAR', label: 'Aadhaar (copy)', documentType: 'AADHAAR', required: true },
        { code: 'PHOTO', label: 'Customer photo', documentType: 'PHOTO', required: true },
        { code: 'PASSBOOK', label: 'Bank passbook or cancelled cheque', documentType: 'PASSBOOK', required: false },
        { code: 'PAN', label: 'PAN card (loans above ₹2,00,000)', documentType: 'PAN', required: false },
      ],
    },
  ], note);
  await updateSetting(db, md, 'company', {
    name: 'MMGC', legalName: 'Max O Max Gold Consulting Pvt. Ltd.', address: '14, D.B. Road, RS Puram, Coimbatore 641002', phone: '0422 400 0000', gstin: '',
  }, note);
  step('Settings: approval limit, flagged-customer policy, best-fit rule, rate age, departments, loan series, checklists');
}

/** ₹ per gram of 916 for the last 6 days and today; 999 and ordinary (750) follow it. Today = sample.ts (₹7,245 / ₹7,904). */
const RATES_916 = [7180, 7195, 7210, 7202, 7228, 7236, 7245];
const rate999 = (r916: number) => Math.round((r916 * 7904) / 7245);
const rate750 = (r916: number) => Math.round((r916 * 5930) / 7245);

async function seedGoldRates(proposer: Actor, md: Actor) {
  const today = todayIST();
  for (let i = 0; i < RATES_916.length; i++) {
    const day = addDays(today, i - (RATES_916.length - 1));
    const r = RATES_916[i]!;
    for (const [purity, rupees] of [[916, r], [999, rate999(r)], [750, rate750(r)]] as const) {
      const { id } = await proposeGoldRate(db, proposer, { rateDate: day, purity, ratePaisePerGram: P(rupees), note: 'Morning rate' });
      // Today's ordinary (750) rate stays proposed: it waits for an MD on the home page (one tap, live in the demo).
      if (!(day === today && purity === 750)) await decideGoldRate(db, md, id, { decision: 'APPROVE' });
    }
  }
  step(`Gold rates: 7 days approved (today 916 ₹${RATES_916.at(-1)}/g); today's ordinary rate proposed and waiting for the MD`);
}

/** A complete v2 gold scheme (every rule chosen). Demo terms, not MMGC's. */
const goldScheme = (o: { rateBps: number; perGram916: number; maxLtvBps: number; months: number; minAmount: number }) => ({
  schemaVersion: 2, interestBasis: 'MONTHLY_RATE', rateBps: o.rateBps, dayCount: 'LOAN_DAY_CHARGED_ASOF_NOT', monthlyToDaily: 'DIV_30',
  annualToDaily: null, minimumDays: 15, graceDays: 7, penalRateBps: 200, penalBasis: 'OVERDUE_INTEREST', penalStart: 'AFTER_INTEREST_DUE',
  penalFrom: 'GRACE_END', partMonthAsFull: null, partMonthCharge: null, partMonthAppliesOn: null, monthCounting: 'CALENDAR_FROM_LOAN_DATE',
  interestDueCycle: { kind: 'MONTHLY_ON_LOAN_DAY' }, firstStubCycle: null, roundingMode: 'PAISA', roundingTieBreak: 'HALF_UP',
  roundingApplies: 'PER_BREAKDOWN_LINE', allocationOrder: ['INTEREST', 'PENAL', 'PRINCIPAL'],
  loanPerGramPaise: { 916: P(o.perGram916), 999: P(Math.round((o.perGram916 * 7904) / 7245)), 750: P(Math.round((o.perGram916 * 5930) / 7245)) },
  maxLtvBps: o.maxLtvBps, tenure: { unit: 'MONTHS', count: o.months }, minAmountPaise: P(o.minAmount), maxAmountPaise: null, emiMethod: null,
});

async function seedSchemes(md: Actor, concernIds: Record<string, string>) {
  const list = [
    { code: 'AP-PRIME', name: 'Gold Prime', concern: 'AP', cfg: goldScheme({ rateBps: 125, perGram916: 5400, maxLtvBps: 7500, months: 12, minAmount: 10_000 }) },
    { code: 'AP-SAVER', name: 'Gold Saver', concern: 'AP', cfg: goldScheme({ rateBps: 100, perGram916: 4600, maxLtvBps: 6500, months: 6, minAmount: 10_000 }) },
    { code: 'MAX-PLUS', name: 'MAX Gold Plus', concern: 'MAX', cfg: goldScheme({ rateBps: 115, perGram916: 5200, maxLtvBps: 7500, months: 12, minAmount: 25_000 }) },
    { code: 'GRC-CLASSIC', name: 'GRC Gold Classic', concern: 'GRC', cfg: goldScheme({ rateBps: 135, perGram916: 5300, maxLtvBps: 7500, months: 12, minAmount: 10_000 }) },
  ];
  const ids: Record<string, string> = {};
  for (const s of list) {
    ids[s.code] = (await createScheme(db, md, { code: s.code, name: s.name, concernId: concernIds[s.concern], loanType: 'GOLD', config: s.cfg })).schemeId;
  }
  step(`Schemes: ${list.map((s) => s.name).join(', ')} (v2, every rule chosen)`);
  return ids;
}

const AGREEMENT_EN = `## Gold loan agreement

{{companyLegalName}} ({{companyName}}), {{companyAddress}}, through its {{branchName}} branch, has given a gold loan to {{customerName}} (customer {{customerCid}}), {{customerAddress}}.

## Loan

Loan number {{loanNo}} dated {{loanDate}}. Principal {{principal}} ({{principalInWords}}). Scheme {{schemeName}}, interest {{interestRate}}, tenure {{tenure}} (ends {{tenureEndDate}}).

## Interest, penal interest and payments

{{schemeTerms}}

## Gold pledged

{{jewelTable}}

Total net weight {{totalNetWeight}}, valued at {{metalValue}} at the approved gold rate of {{goldRateDate}}.

## Signatures

Customer: ____________________        For {{companyName}}: ____________________`;

const AGREEMENT_TA = `## தங்க நகைக் கடன் ஒப்பந்தம்

{{companyLegalName}} ({{companyName}}), {{companyAddress}}, தனது {{branchName}} கிளை மூலம், {{customerName}} (வாடிக்கையாளர் எண் {{customerCid}}), {{customerAddress}} அவர்களுக்குத் தங்க நகைக் கடன் வழங்கியுள்ளது.

## கடன் விவரம்

கடன் எண் {{loanNo}}, தேதி {{loanDate}}. அசல் தொகை {{principal}} ({{principalInWords}}). திட்டம் {{schemeName}}, வட்டி {{interestRate}}, கால அளவு {{tenure}} (முடிவு {{tenureEndDate}}).

## வட்டி, அபராத வட்டி மற்றும் செலுத்துதல்

{{schemeTerms}}

## அடமானம் வைக்கப்பட்ட தங்கம்

{{jewelTable}}

மொத்த நிகர எடை {{totalNetWeight}}; {{goldRateDate}} அன்று அங்கீகரிக்கப்பட்ட தங்க விலையில் மதிப்பு {{metalValue}}.

## கையொப்பங்கள்

வாடிக்கையாளர்: ____________________        {{companyName}} சார்பாக: ____________________`;

async function seedAgreements(md: Actor) {
  for (const [language, body] of [['en', AGREEMENT_EN], ['ta', AGREEMENT_TA]] as const) {
    const [cur] = await db.select({ version: documentTemplateVersions.version }).from(documentTemplateVersions)
      .where(and(eq(documentTemplateVersions.kind, 'LOAN_AGREEMENT'), eq(documentTemplateVersions.language, language)))
      .orderBy(desc(documentTemplateVersions.version)).limit(1);
    await addTemplateVersion(db, md, {
      kind: 'LOAN_AGREEMENT', language, body, isDraft: false, note: language === 'en' ? 'Gold loan agreement — English' : 'Gold loan agreement — Tamil', expectedVersion: cur?.version ?? 0,
    });
  }
  step('Loan agreement: FINAL demo wording published in English and Tamil');
}

// ---------------------------------------------------------------- the imported loan book (Stage 2 importer)

const ddmmyyyy = (iso: string) => `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;
const STREETS = ['Nehru Street', 'Gandhi Road', 'Bharathi Nagar', 'Avinashi Road', 'Mettupalayam Road', 'Perundurai Road', 'Kamaraj Salai', 'Anna Nagar'];
const AREA: Record<string, string> = {
  'Coimbatore — RS Puram': 'RS Puram, Coimbatore 641002', 'Coimbatore — Gandhipuram': 'Gandhipuram, Coimbatore 641012',
  Tiruppur: 'Tiruppur 641601', Erode: 'Erode 638001',
};
/** A full made-up mobile for a sample customer (sample.ts shows only the last 4 digits). */
const phoneOf = (i: number, masked: string) => `9843${String(i + 10).padStart(2, '0')}${masked.slice(-4)}`;

async function importBook(md: Actor) {
  const header = ['S.No', 'CID', 'Full name', 'Contact', 'Aadhaar', 'Address', 'Branch', 'Concern', 'Type', 'Sub head', 'Principal', 'ROI',
    'Loan date', 'Pending principal', 'Pending int', 'Months'];
  const rows: (string | number | null)[][] = [header];
  LOANS.forEach((l, i) => {
    // % a month: the book scheme of the loan's concern for gold loans (sample.ts, the same rate the servicing screens use).
    const roi = l.type === 'GOLD' ? BOOK_SCHEMES[l.concern]!.ratePctMonth : l.type === 'CAR' ? 1.17 : 1.5;
    const months = l.daysOverdue > 0 ? Math.ceil(l.daysOverdue / 30) : 1;
    rows.push([
      i + 1, l.cid, l.customer, phoneOf(i, l.phone), fakeAadhaar(1021 + i), `${10 + i * 3}, ${STREETS[i % STREETS.length]}, ${AREA[l.branch]}`, l.branch,
      l.concern, l.type, l.loanNo, l.principalPaise / 100, roi, ddmmyyyy(l.openedOn), l.principalPaise / 100, l.interestDuePaise / 100, months,
    ]);
    const total: (string | number | null)[] = new Array(header.length).fill(null);
    total[2] = 'Total';
    total[13] = l.principalPaise / 100;
    total[14] = l.interestDuePaise / 100;
    rows.push(total);
  });
  const bytes = await buildXlsx([{ name: 'MASTER', rows }]);
  const s3 = s3FromEnv();
  await ensureBucket(s3, filesBucket());
  const { batchId } = await createImportBatch(db, s3, md, { bytes, name: 'MASTER DATA.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const fields = ['sno', 'cid', 'customerName', 'phone', 'aadhaar', 'address', 'branch', 'concern', 'loanType', 'subHead', 'principal', 'roi',
    'loanDate', 'pendingPrincipal', 'pendingInterest', 'monthsDue'] as const;
  const columns = { MASTER: Object.fromEntries(header.map((h, i) => [h, fields[i]!])) };
  const version = async () => (await db.query.importBatches.findFirst({ where: (b, { eq: e }) => e(b.id, batchId) }))!.version;
  await confirmImportMapping(db, md, {
    batchId, columns, expectedVersion: await version(),
    options: { asOfDate: todayIST(), defaultBranchCode: BRANCH_CODE['cbe-rs'], defaultConcernCode: null, defaultLoanType: null },
  });
  const report = await runImportChecks(db, s3, md, batchId);
  if (report.unresolvedBlockers > 0) {
    const issues = await listImportIssues(db, md, batchId);
    throw new Error(`The demo sheet has ${report.unresolvedBlockers} blocking issue(s): ${JSON.stringify(issues.rows.slice(0, 5).map((i) => [i.code, i.message]))}`);
  }
  await acceptImport(db, md, batchId, await version());
  const r = await commitImport(db, md, batchId);
  const posted = await postPendingOpeningBalances(db, md);
  step(`Import: ${r.customersCreated} customers and ${r.loansCreated} loans from the MASTER sheet; ${posted.posted} opening balances posted to the ledger`);
}

// ---------------------------------------------------------------- pictures (made up)

const JEWEL_ART: Record<string, string> = {
  CHAIN: Array.from({ length: 13 }, (_, i) => `<ellipse cx="${80 + i * 25}" cy="${150 + Math.round(60 * Math.sin((i / 12) * Math.PI))}" rx="14" ry="9" fill="none" stroke="url(#g)" stroke-width="6"/>`).join(''),
  NECKLACE: '<path d="M90 110 Q240 300 390 110" fill="none" stroke="url(#g)" stroke-width="14"/><circle cx="240" cy="225" r="26" fill="url(#g)"/><circle cx="240" cy="225" r="10" fill="#b3122e"/>',
  BANGLE: '<circle cx="190" cy="180" r="85" fill="none" stroke="url(#g)" stroke-width="22"/><circle cx="290" cy="180" r="85" fill="none" stroke="url(#g)" stroke-width="22"/>',
  RING: '<circle cx="240" cy="190" r="70" fill="none" stroke="url(#g)" stroke-width="20"/><circle cx="240" cy="112" r="18" fill="#e8f4ff" stroke="url(#g)" stroke-width="6"/>',
  EARRING: '<circle cx="170" cy="120" r="16" fill="url(#g)"/><path d="M170 136 L150 230 L190 230 Z" fill="url(#g)"/><circle cx="310" cy="120" r="16" fill="url(#g)"/><path d="M310 136 L290 230 L330 230 Z" fill="url(#g)"/>',
  COIN: '<circle cx="240" cy="180" r="90" fill="url(#g)"/><circle cx="240" cy="180" r="72" fill="none" stroke="#8a6a14" stroke-width="4"/><text x="240" y="195" font-size="40" text-anchor="middle" fill="#8a6a14" font-family="sans-serif">999</text>',
};

async function jewelPhoto(category: string, label: string): Promise<Uint8Array> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f6dc7a"/><stop offset=".5" stop-color="#d4a62a"/><stop offset="1" stop-color="#9c7414"/></linearGradient>
<radialGradient id="bg" cx=".5" cy=".45" r=".7"><stop offset="0" stop-color="#3a3f4a"/><stop offset="1" stop-color="#15171c"/></radialGradient></defs>
<rect width="480" height="360" fill="url(#bg)"/>${JEWEL_ART[category] ?? JEWEL_ART.RING}
<text x="16" y="342" font-size="15" fill="#c9ced8" font-family="sans-serif">${label}</text></svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}

async function transferSlip(utr: string, amount: string, customer: string): Promise<Uint8Array> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="560" height="300"><rect width="560" height="300" fill="#ffffff"/>
<rect x="0" y="0" width="560" height="56" fill="#1d3b6e"/><text x="20" y="36" font-size="20" fill="#fff" font-family="sans-serif">Fund transfer · confirmation</text>
<g font-family="sans-serif" font-size="17" fill="#1a1a1a"><text x="20" y="100">Status: SUCCESS</text><text x="20" y="132">Mode: IMPS</text>
<text x="20" y="164">UTR: ${utr}</text><text x="20" y="196">Amount: ${amount}</text><text x="20" y="228">Beneficiary: ${customer}</text></g></svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}

// ---------------------------------------------------------------- gold loans through the real journey

interface JewelSpec { description: string; category: string; gross: number; stone?: number; purity?: number; method?: 'XRF' | 'TOUCHSTONE'; huid?: string }
interface LoanPlan {
  cid: string;
  jewels: JewelSpec[];
  scheme: string;
  /** Required when the scheme is not the recommended one. */
  reason?: string;
  amount: number;
  /** How far the journey goes. */
  until: 'BOOKED' | 'PAYOUT_CHECK' | 'MD_APPROVAL';
}

const mg = (g: number) => Math.round(g * 1000);

async function customerIdOf(cid: string): Promise<{ id: string; name: string }> {
  const c = await db.query.customers.findFirst({ where: (x, { eq: e }) => e(x.cid, cid) });
  if (!c) throw new Error(`Customer ${cid} was not imported`);
  return { id: c.id, name: c.fullName };
}

async function versionOf(requestId: string) {
  return (await db.select({ v: requests.version }).from(requests).where(eq(requests.id, requestId)))[0]!.v;
}
async function appraisalVersion(id: string) {
  return (await db.query.appraisals.findFirst({ where: (a, { eq: e }) => e(a.id, id) }))!.version;
}

/** Operations hands the customer to the appraisers; the appraiser takes it, weighs, tests, photographs. */
async function appraise(ops: Actor, appraiser: Actor, customerId: string, jewels: JewelSpec[], complete: boolean): Promise<string> {
  const { appraisalId } = await requestAppraisal(db, ops, { customerId });
  await takeAppraisal(db, appraiser, appraisalId, await appraisalVersion(appraisalId));
  for (const j of jewels) {
    const purity = j.purity ?? 916;
    const { jewelId } = await addJewel(db, appraiser, appraisalId, {
      description: j.description, category: j.category, grossMg: mg(j.gross), stoneMg: mg(j.stone ?? 0), declaredPurityPpt: purity,
      testedPurityPpt: purity, purityPpt: purity, testMethod: j.method ?? 'XRF', purityOverrideReason: null, huid: j.huid ?? null,
    });
    await addJewelPhoto(db, appraiser, jewelId, { bytes: await jewelPhoto(j.category, j.description), mime: 'image/png' });
  }
  if (complete) await completeAppraisal(db, appraiser, appraisalId, await appraisalVersion(appraisalId));
  return appraisalId;
}

async function runLoan(plan: LoanPlan, who: Record<string, Person>, schemeIds: Record<string, string>, bankAccountId: string): Promise<string> {
  const ops = who.s3!.actor; // M. Arun, Operations, RS Puram
  const appraiser = who.s4!.actor; // P. Devi, the appraiser of record
  const checker = who.s15!.actor; // R. Sathish, the appraiser check
  const oh = who.s2!.actor; // K. Lakshmi
  const md = who.s1!.actor;
  const preparer = who.s5!.actor; // S. Karthik
  const payoutChecker = who.s6!.actor; // V. Priya
  const c = await customerIdOf(plan.cid);

  // The customer's bank account goes into the KYC vault (Stage 2) — payouts go only to the customer's own account.
  const account = `${50100}${randomInt(1_000_000, 9_999_999)}`;
  const { id: bankSecretId } = await storeKycSecret(db, ops, { customerId: c.id, kind: 'BANK_ACCOUNT', value: account, ifsc: 'IOBA0001234', bankName: 'Indian Overseas Bank' });

  const appraisalId = await appraise(ops, appraiser, c.id, plan.jewels, true);
  const { requestId, ref } = await submitGoldLoanRequest(db, ops, {
    appraisalId, schemeId: schemeIds[plan.scheme], schemeVersion: 1, schemeChoiceReason: plan.reason ?? null, amountPaise: P(plan.amount),
    checklist: [
      { itemCode: 'AADHAAR', status: 'WITH_US', note: null }, { itemCode: 'PHOTO', status: 'WITH_US', note: null },
      { itemCode: 'PASSBOOK', status: 'WITH_US', note: null }, { itemCode: 'PAN', status: plan.amount > 200_000 ? 'WITH_US' : 'NOT_MARKED', note: null },
    ],
  });
  await decideStep(db, checker, { requestId, expectedVersion: await versionOf(requestId), decision: 'APPROVE', reason: 'Weights and purity re-checked at the counter.' });
  if (plan.until === 'MD_APPROVAL') return ref;
  // Up to the OH's limit the OH approves; above it the MD (the chain picks the step from approval.limits).
  const approver = plan.amount > 200_000 ? md : oh;
  await decideStep(db, approver, { requestId, expectedVersion: await versionOf(requestId), decision: 'APPROVE', reason: null });

  const utr = `KCBN${todayIST().replace(/-/g, '').slice(2)}${randomInt(100_000, 999_999)}`;
  const amountText = `₹${plan.amount.toLocaleString('en-IN')}`;
  const s3 = s3FromEnv();
  const { documentId } = await uploadPayoutProof(db, s3, preparer, {
    requestId, file: { bytes: await transferSlip(utr, amountText, c.name), mime: 'image/png', name: `${utr}.png` },
  });
  await preparePayout(db, preparer, {
    requestId, expectedVersion: await versionOf(requestId), purpose: 'LOAN_DISBURSAL', mode: 'BANK', sourceAccountId: bankAccountId, reference: utr,
    proofDocumentId: documentId, beneficiaryKycSecretId: bankSecretId, beneficiaryUpiSecretId: null,
  });
  if (plan.until === 'PAYOUT_CHECK') return ref;

  const payout = await db.query.payouts.findFirst({ where: (p, { eq: e }) => e(p.requestId, requestId) });
  const booked = await checkPayout(db, payoutChecker, { payoutId: payout!.id, expectedVersion: payout!.version });
  if (booked.kind !== 'GOLD_LOAN_BOOKED') throw new Error(`Expected a booked gold loan, got ${booked.kind}`);
  // As the screen does right after the check (the worker would retry otherwise): the agreement, slip and receipt PDFs.
  await generateLoanDocuments(db, payoutChecker, booked.loanId);
  return `${ref} → ${booked.subHead}`;
}

async function seedLoans(who: Record<string, Person>, schemeIds: Record<string, string>, md: Actor, concernIds: Record<string, string>) {
  // The same company accounts as Treasury and Daily close (src/demo/funding.ts → POSITIONS). Each starts the day with
  // its opening balance (posted against the concern's opening equity), so today's payouts leave the Treasury figures.
  const banks = [
    { concern: 'AP', name: 'Kongu Co-op Bank — AP current account', bankName: 'Kongu Co-operative Bank', last4: '0042', opening: 23_00_400 },
    { concern: 'GRC', name: 'Cauvery Grameen Bank — GRC current account', bankName: 'Cauvery Grameen Bank', last4: '7719', opening: 8_62_300 },
    { concern: 'MAX', name: 'Kongu Co-op Bank — MAX current account', bankName: 'Kongu Co-operative Bank', last4: '0518', opening: 6_64_900 },
  ];
  const bankOf: Record<string, string> = {};
  for (const b of banks) {
    const acct = await addBankAccount(db, md, { name: b.name, bankName: b.bankName, last4: b.last4 });
    bankOf[b.concern] = acct.id;
    await post(db, md, {
      kind: 'OPENING_BALANCE', businessDate: todayIST(), narration: `Opening balance of ${b.bankName} ••${b.last4} (${b.concern})`,
      branchId: md.branchId, concernId: concernIds[b.concern],
      entries: [
        { accountCode: acct.code, side: 'DR', amountPaise: BigInt(P(b.opening)), loanId: null, memo: null },
        { accountCode: accountCode.openingEquity(b.concern), side: 'CR', amountPaise: BigInt(P(b.opening)), loanId: null, memo: null },
      ],
    });
  }

  const plans: LoanPlan[] = [
    {
      cid: 'CID1021', scheme: 'AP-PRIME', amount: 120_000, until: 'BOOKED',
      jewels: [
        { description: 'Rope chain', category: 'CHAIN', gross: 24.35, stone: 0, huid: 'K7M2Q9' },
        { description: 'Bangles (pair)', category: 'BANGLE', gross: 16.8, stone: 0.4, method: 'TOUCHSTONE' },
      ],
    },
    {
      cid: 'CID1029', scheme: 'AP-PRIME', amount: 45_000, until: 'BOOKED',
      jewels: [
        { description: 'Jhumka earrings', category: 'EARRING', gross: 7.2, stone: 0.6 },
        { description: 'Ring with stone', category: 'RING', gross: 4.85, stone: 0.35 },
      ],
    },
    {
      cid: 'CID1025', scheme: 'MAX-PLUS', amount: 150_000, until: 'BOOKED',
      reason: 'Her earlier loan (GL-MAX-0112) is under MAX; she asked to keep the new loan there too.',
      jewels: [{ description: 'Kasu mala necklace', category: 'NECKLACE', gross: 35.6, stone: 1.1, huid: 'P3D8L1' }],
    },
    {
      cid: 'CID1034', scheme: 'AP-PRIME', amount: 240_000, until: 'PAYOUT_CHECK',
      jewels: [
        { description: 'Long chain', category: 'CHAIN', gross: 31.4, stone: 0 },
        { description: 'Bangles (set of 4)', category: 'BANGLE', gross: 21.9, stone: 0.5 },
      ],
    },
    {
      cid: 'CID1033', scheme: 'AP-PRIME', amount: 325_000, until: 'MD_APPROVAL',
      jewels: [
        { description: 'Haram necklace', category: 'NECKLACE', gross: 42.75, stone: 2.15, huid: 'B9X4T6' },
        { description: 'Gold coin', category: 'COIN', gross: 8.0, stone: 0, purity: 999 },
        { description: 'Bangles (pair)', category: 'BANGLE', gross: 17.5, stone: 0 },
      ],
    },
  ];
  for (const plan of plans) step(`Gold loan ${plan.cid}: ${await runLoan(plan, who, schemeIds, bankOf[plan.scheme.split('-')[0]!]!)} (${plan.until.replace('_', ' ').toLowerCase()})`);

  // A walk-in customer registered today (Stage 2), whose gold is with the appraiser right now (in progress).
  const ops = who.s3!.actor;
  const { customerId, cid } = await registerCustomer(db, ops, {
    fullName: 'Nandhini Raghavan', address: '27, Venkatasamy Road West, RS Puram, Coimbatore', pincode: '641002', gender: 'FEMALE',
    aadhaarNumber: fakeAadhaar(1040), preferredLanguage: 'ta', phones: [{ phone: '9843771520', isPrimary: true, whatsapp: true }],
    bankAccount: { accountNumber: '50100778811223', ifsc: 'IOBA0001234', bankName: 'Indian Overseas Bank' },
  });
  await appraise(ops, who.s4!.actor, customerId, [
    { description: 'Mangalsutra chain', category: 'CHAIN', gross: 18.4, stone: 0.2 },
    { description: 'Stud earrings', category: 'EARRING', gross: 3.9, stone: 0.3 },
  ], false);
  step(`Appraisal in progress: walk-in customer ${cid} (registered today), 2 jewels weighed by P. Devi`);
}

// ---------------------------------------------------------------- Stage 3b and Stage 4 (servicing, custody)

const HEAD = '{{companyLegalName}} ({{companyName}}), {{companyAddress}} — {{branchName}}';
/** Sample wording for the Stage 3b documents (an MD writes MMGC's own in Settings → Document templates). */
const DOCS_3B: Record<string, { en: string; ta: string }> = {
  PAYMENT_RECEIPT: {
    en: `## Payment receipt\n\n${HEAD}\n\nReceipt {{receiptNo}} dated {{receiptDate}}. Received from {{customerName}} (customer {{customerCid}}) for loan {{loanNo}}: {{amountPaid}} ({{amountInWords}}) by {{paymentMode}} {{paymentReference}}.\n\n{{allocationTable}}\n\nBalance after this payment: {{balanceAfter}}. Credit held: {{creditHeld}}. Next due {{nextDueDate}}: {{nextDueAmount}}.\n\n{{upiQr}}`,
    ta: `## பணம் பெற்ற ரசீது\n\n${HEAD}\n\nரசீது எண் {{receiptNo}}, தேதி {{receiptDate}}. கடன் {{loanNo}}க்காக {{customerName}} ({{customerCid}}) அவர்களிடமிருந்து {{amountPaid}} ({{amountInWords}}) {{paymentMode}} {{paymentReference}} மூலம் பெறப்பட்டது.\n\n{{allocationTable}}\n\nமீதித் தொகை: {{balanceAfter}}. வரவு இருப்பு: {{creditHeld}}. அடுத்த தவணை {{nextDueDate}}: {{nextDueAmount}}.\n\n{{upiQr}}`,
  },
  CLOSURE_SLIP: {
    en: `## Loan closure slip\n\n${HEAD}\n\nLoan {{loanNo}} of {{customerName}} (customer {{customerCid}}) was closed on {{closureDate}}. Amount settled: {{amountSettled}}.\n\n{{settlementTable}}\n\n## Gold returned\n\n{{jewelTable}}\n\nTotal net weight {{totalNetWeight}}.\n\nCustomer: ____________________        For {{companyName}}: ____________________`,
    ta: `## கடன் முடிப்புச் சீட்டு\n\n${HEAD}\n\n{{customerName}} ({{customerCid}}) அவர்களின் கடன் {{loanNo}} {{closureDate}} அன்று முடிக்கப்பட்டது. செலுத்திய தொகை: {{amountSettled}}.\n\n{{settlementTable}}\n\n## திருப்பி அளிக்கப்பட்ட தங்கம்\n\n{{jewelTable}}\n\nமொத்த நிகர எடை {{totalNetWeight}}.\n\nவாடிக்கையாளர்: ____________________        {{companyName}} சார்பாக: ____________________`,
  },
  TOPUP_ADDENDUM: {
    en: `## Top-up addendum\n\n${HEAD}\n\nOn {{topUpDate}} loan {{loanNo}} of {{customerName}} (customer {{customerCid}}) is increased by {{topUpAmount}} ({{topUpAmountInWords}}), within the eligible amount of {{eligibleAmount}} at the gold rate of {{goldRateDate}}.\n\nInterest taken: {{interestDeducted}}. Penal interest taken: {{penalDeducted}}. Paid out: {{netPayout}} ({{netPayoutInWords}}).\n\nPrincipal before: {{principalBefore}}. Principal after: {{principalAfter}}.\n\n{{schemeTerms}}\n\nCustomer: ____________________        For {{companyName}}: ____________________`,
    ta: `## கூடுதல் கடன் இணைப்பு\n\n${HEAD}\n\n{{topUpDate}} அன்று {{customerName}} ({{customerCid}}) அவர்களின் கடன் {{loanNo}} {{topUpAmount}} ({{topUpAmountInWords}}) கூடுதலாக்கப்படுகிறது; {{goldRateDate}} தங்க விலையில் தகுதித் தொகை {{eligibleAmount}}.\n\nபிடித்த வட்டி: {{interestDeducted}}. பிடித்த அபராத வட்டி: {{penalDeducted}}. வழங்கிய தொகை: {{netPayout}} ({{netPayoutInWords}}).\n\nமுன் அசல்: {{principalBefore}}. பின் அசல்: {{principalAfter}}.\n\n{{schemeTerms}}\n\nவாடிக்கையாளர்: ____________________        {{companyName}} சார்பாக: ____________________`,
  },
  PURCHASE_CONSENT: {
    en: `## Consent to sell gold\n\n${HEAD}\n\nI, {{customerName}} (customer {{customerCid}}), agree to sell the gold below to {{companyName}} (purchase {{purchaseRef}}, {{purchaseDate}}).\n\n{{jewelTable}}\n\nTotal net weight {{totalNetWeight}} at {{goldRate}} ({{goldRateDate}}): {{metalValue}}.\n\n{{deductionTable}}\n\nLoan settled from it: {{loanSettlement}}. Net payable to me: {{netPayable}} ({{netPayableInWords}}).\n\nCustomer: ____________________`,
    ta: `## தங்கம் விற்பதற்கான ஒப்புதல்\n\n${HEAD}\n\n{{customerName}} ({{customerCid}}) ஆகிய நான், கீழ்க்கண்ட தங்கத்தை {{companyName}}க்கு விற்க ஒப்புக்கொள்கிறேன் (கொள்முதல் {{purchaseRef}}, {{purchaseDate}}).\n\n{{jewelTable}}\n\nமொத்த நிகர எடை {{totalNetWeight}}, விலை {{goldRate}} ({{goldRateDate}}): {{metalValue}}.\n\n{{deductionTable}}\n\nகடன் கழிவு: {{loanSettlement}}. எனக்குச் செலுத்த வேண்டிய தொகை: {{netPayable}} ({{netPayableInWords}}).\n\nவாடிக்கையாளர்: ____________________`,
  },
  PURCHASE_SLIP: {
    en: `## Gold purchase slip\n\n${HEAD}\n\nPurchase {{purchaseRef}} dated {{purchaseDate}} from {{customerName}} (customer {{customerCid}}).\n\n{{jewelTable}}\n\nTotal net weight {{totalNetWeight}} at {{goldRate}} ({{goldRateDate}}): {{metalValue}}.\n\n{{deductionTable}}\n\nLoan settled: {{loanSettlement}}. Paid: {{netPayable}} ({{netPayableInWords}}) by {{payoutMode}} {{payoutReference}}.`,
    ta: `## தங்கக் கொள்முதல் சீட்டு\n\n${HEAD}\n\n{{customerName}} ({{customerCid}}) அவர்களிடமிருந்து கொள்முதல் {{purchaseRef}}, தேதி {{purchaseDate}}.\n\n{{jewelTable}}\n\nமொத்த நிகர எடை {{totalNetWeight}}, விலை {{goldRate}} ({{goldRateDate}}): {{metalValue}}.\n\n{{deductionTable}}\n\nகடன் கழிவு: {{loanSettlement}}. செலுத்தியது: {{netPayable}} ({{netPayableInWords}}), {{payoutMode}} {{payoutReference}}.`,
  },
};

async function seedServicingDocuments(md: Actor) {
  for (const [kind, bodies] of Object.entries(DOCS_3B)) {
    for (const language of ['en', 'ta'] as const) {
      await addTemplateVersion(db, md, { kind: kind as never, language, body: bodies[language], isDraft: false, note: `Sample wording (${language === 'en' ? 'English' : 'Tamil'})`, expectedVersion: 0 });
    }
  }
  step('Document wording: receipt, closure slip, top-up addendum, purchase consent and slip published in English and Tamil');
}

/** Stage 4 custody / insurance settings — DEMO values (each is an MD's choice; MMGC's answers replace them). */
const STAGE4_DEMO_SETTINGS = {
  'custody.weightToleranceMg': 0,
  'custody.handoverAlert': { receiverAfterMinutes: 10, ohAfterMinutes: 30 },
  'custody.counterToLocker': { mode: 'WITHIN_MINUTES', minutes: 60 },
  'custody.unfreeze': { excludeInvolvedStaff: true, allowReferenceCorrection: true },
  'custody.audit': {
    frequency: 'WEEKLY', sample: { kind: 'PERCENT_OF_LOTS', value: 5, minimumLots: 2 }, startWindow: { from: '00:00', to: '23:59' },
    completeWithinHours: 8, secondPersonRoles: ['OH', 'COMPLIANCE'],
  },
  'custody.openingLots': { sheetWeightDifference: 'FLAG_TO_OH' },
  'custody.transitAlert': { ohAfterMinutes: 60, mdAfterMinutes: 120 },
  'custody.runnerLocation': { whenUnavailable: 'ALLOW_WITH_REASON_AND_ALERT' },
  'custody.syncConflict': { freezeLot: true },
  'insurance.check': { valuationBasis: 'METAL_VALUE_LATEST_APPROVED_RATE', expiryWarningDays: 30, earlyWarningPercentOfCover: null },
} as const;

async function seedServicingSettings(md: Actor) {
  const note = 'Opening configuration';
  // Stage 3b money rules (payments, top-up, renewal, closing, purchase): the same values the test suites use.
  for (const [key, value] of Object.entries(STAGE3B_TEST_SETTINGS)) await updateSetting(db, md, key as never, value as never, note);
  for (const [key, value] of Object.entries(STAGE4_DEMO_SETTINGS)) await updateSetting(db, md, key as never, value as never, note);
  step('Settings: servicing (payments, top-up, renewal, closing, purchase) and gold custody rules saved');
}

const loanBySubHead = async (subHead: string) => {
  const l = await db.query.loans.findFirst({ where: (x, { eq: e }) => e(x.subHead, subHead) });
  if (!l) throw new Error(`Loan ${subHead} was not found`);
  return l;
};

/** Counter → locker: the appraiser (holding the lot at the counter) gives it; the locker keeper weighs, photographs, receives. */
async function moveToLocker(subHead: string, giver: Actor, receiver: Actor, locker: { id: string; staffId: string }) {
  const loan = await loanBySubHead(subHead);
  const lot = loan.goldLotId ? await db.query.goldLots.findFirst({ where: (x, { eq: e }) => e(x.id, loan.goldLotId!) }) : undefined;
  if (!lot) throw new Error(`Loan ${subHead} has no gold lot`);
  const geo = { status: 'NOT_REQUIRED' as const };
  const h = await startHandover(db, giver, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: locker.id, staffId: locker.staffId }, geo });
  const { key } = await uploadCustodyPhoto(db, s3FromEnv(), receiver, {
    lotId: lot.id, scopeId: h.handoverId, file: { bytes: await jewelPhoto('NECKLACE', `${subHead} · sealed packet`), mime: 'image/png' },
  });
  await receiveHandover(db, receiver, { handoverId: h.handoverId, weighedGrossGrams: (lot.referenceGrossMg / 1000).toFixed(3), photoKeys: [key], geo });
  return h.ref;
}

async function seedCustody(who: Record<string, Person>) {
  const md = who.s1!.actor;
  const withDevice = (a: Actor): Actor => ({ ...a, deviceId: newDeviceId() });
  const appraiser = withDevice(who.s4!.actor);
  const keeper = withDevice(who.s7!.actor); // J. Manikandan, locker keeper at RS Puram
  const { locationId } = await createLocation(db, md, { branchId: who.s7!.branchId, code: 'VAULT-1', name: 'Main strong room' });
  const locker = { id: locationId, staffId: keeper.staffId };
  const moved: string[] = [];
  for (const subHead of ['GL-AP-1050', 'GL-MAX-0114']) moved.push(`${subHead} (${await moveToLocker(subHead, appraiser, keeper, locker)})`);
  step(`Gold custody: locker "Main strong room" at RS Puram; ${moved.join(', ')} moved counter → locker; GL-AP-1051 still at the counter`);
}

async function seedServicing(who: Record<string, Person>, schemeIds: Record<string, string>) {
  const ops = who.s3!.actor;
  const oh = who.s2!.actor;
  // Interest payments on two imported loans (cash, at the counter).
  // Two imported loans of the counter's own branch (RS Puram): staff see only their branch's loans.
  const candidates = await db.query.loans.findMany({ where: (x, { eq: e, and: a }) => a(e(x.status, 'OPEN'), e(x.type, 'GOLD'), e(x.source, 'IMPORT')) });
  const imported: typeof candidates = [];
  for (const l of candidates) {
    const c = await db.query.customers.findFirst({ where: (x, { eq: e }) => e(x.id, l.customerId) });
    if (c?.branchId === ops.branchId && imported.length < 2) imported.push(l);
  }
  const paid: string[] = [];
  const schemeOfConcern: Record<string, string> = { AP: 'AP-PRIME', MAX: 'MAX-PLUS', GRC: 'GRC-CLASSIC' };
  for (const l of imported) {
    // The MD assigns the imported loan its scheme first (Imported loans screen); the other imported loans wait there.
    const c = await db.query.concerns.findFirst({ where: (x, { eq: e }) => e(x.id, l.concernId) });
    await assignImportedScheme(db, who.s1!.actor, {
      loanId: l.id, schemeId: schemeIds[schemeOfConcern[c!.code]!], schemeVersion: 1, openingAnchor: 'AS_OF_DATE', reason: 'Matches the sheet',
    });
    const q = await quotePayment(db, ops, { loanId: l.id, amountPaise: P(2_000), excessChoice: null });
    const r = await takePayment(db, ops, {
      loanId: l.id, amountPaise: P(2_000), mode: 'CASH', reference: null, proofDocumentId: null,
      excessChoice: q.plan.excessPaise > 0n ? 'CUSTOMER_CREDIT' : null, expectedSplit: expectedSplitOf(q),
    });
    paid.push(`${l.subHead} ₹2,000 (${r.receiptNo})`);
  }
  step(`Payments: ${paid.join(', ')}`);

  // A top-up waiting for the OH, on a loan whose gold is in the locker.
  const topLoan = await loanBySubHead('GL-AP-1050');
  const tq = await quoteTopUp(db, ops, { loanId: topLoan.id, amountPaise: P(20_000) });
  const tr = await requestTopUp(db, ops, { loanId: topLoan.id, amountPaise: P(20_000), expectedNetPayoutPaise: tq.netPayoutPaise.toString() });
  step(`Top-up: ₹20,000 on GL-AP-1050 waiting for the OH (${tr.ref})`);

  // A loan closed today at the counter (cash); its gold waits to be handed back to the customer.
  const closeLoanRow = await loanBySubHead('GL-AP-1051');
  const cq = await quoteClosing(db, ops, { loanId: closeLoanRow.id });
  await closeLoan(db, ops, { loanId: closeLoanRow.id, expectedTotalPaise: cq.totalPaise.toString(), mode: 'CASH' });
  step(`Closing: GL-AP-1051 closed today (cash ₹${(Number(cq.totalPaise) / 100).toLocaleString('en-IN')}); its gold waits for hand-back`);
  void oh;
}

// ---------------------------------------------------------------- Stage 5 (takeovers)

/** A small receipt-like picture for the sample takeovers (made-up lender, numbers and weights). */
async function receiptPicture(lender: string, loanNo: string, grams: string, amount: string): Promise<Uint8Array> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="360"><rect width="600" height="360" fill="#fffdf5" stroke="#999"/>
    <text x="24" y="48" font-size="26" font-family="sans-serif" font-weight="bold">${lender}</text>
    <text x="24" y="86" font-size="18" font-family="sans-serif">GOLD LOAN RECEIPT (SAMPLE)</text>
    <text x="24" y="140" font-size="20" font-family="monospace">Loan No: ${loanNo}</text>
    <text x="24" y="176" font-size="20" font-family="monospace">Date   : 2026-09-14</text>
    <text x="24" y="212" font-size="20" font-family="monospace">Gross  : ${grams} g   Items: 3</text>
    <text x="24" y="248" font-size="20" font-family="monospace">Closing: Rs ${amount}</text></svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}

/**
 * Stage 6 · A + B: LTV basis and scope are MMGC's to decide (required, no default) — the demo sets stand-in values, marked
 * "Demo" in the settings history. Every customer with a live loan goes to the demo collector; then every live gold loan
 * is revalued at the seeded rates and today's morning list is built.
 */
async function seedRisk(who: Record<string, Person>) {
  const md = who.s1!.actor;
  const note = 'Demo: stand-in value for the presentation — not an MMGC decision';
  await updateSetting(db, md, 'risk.ltvBasis', { owed: 'PRINCIPAL_INTEREST_PENAL', sellingDeductionBps: 0 }, note);
  await updateSetting(db, md, 'risk.ltvScope', 'EACH_LOAN', note);
  // E1: stand-in margin-call rules (MMGC has not answered 6.131–6.144). Demo loans are all Safe: approve a much lower gold
  // rate and press "Revalue now" (/risk/bands) to see a margin call raised.
  await updateSetting(db, md, 'marginCall.trigger', { kind: 'TOP_TWO_BANDS' }, note);
  await updateSetting(db, md, 'marginCall.cure', { kind: 'SAFE_BAND' }, note);
  await updateSetting(db, md, 'marginCall.terms', { deadlineDays: 7, extension: { by: 'OH', maxDays: 5 }, onLapse: { kind: 'SECOND_NOTICE', days: 3 } }, note);
  const collector = Object.values(who).find((p) => p.roles.includes('COLLECTION'));
  const oh = Object.values(who).find((p) => p.roles.includes('OH'));
  if (collector && oh) {
    const live = await db.selectDistinct({ id: loans.customerId }).from(loans).where(ne(loans.status, 'CLOSED'));
    if (live.length > 0) await assignCustomers(db, oh.actor, { customerIds: live.map((r) => r.id), collectorStaffId: collector.actor.staffId, reason: 'Demo: one collector for every customer' });
  }
  const r = await runRevaluation(db);
  const list = await buildMorningList(db);
  console.log(`Stage 6: ${r.written} loans revalued (${r.valueUnknown} value unknown, ${r.bandTasksRaised} band tasks); morning list ${list.items} customers.`);
  // C / D samples: a holiday, one logged call, and today's reminders (the texts are DigitalVetri drafts until an MD
  // approves them, so the MD gets a "no approved text" item; approve one on Message templates, then "Build now").
  try {
    await addHoliday(db, md, { date: '2027-01-15', name: 'Pongal (sample)' });
    const first = await db.select({ id: loans.id, customerId: loans.customerId }).from(loans).where(and(ne(loans.status, 'CLOSED'), eq(loans.source, 'NATIVE'))).limit(1);
    if (collector && first[0]) {
      await logFollowUp(db, collector.actor, { customerId: first[0].customerId, loanIds: [first[0].id], channel: 'CALL', outcome: 'OTHER', note: 'Sample: customer asked for the amount on WhatsApp' });
    }
    const rem = await buildReminders(db);
    console.log(`Stage 6 reminders: ${rem.queued} queued, ${rem.templateMissing} held (no approved text), ${rem.callInstead} call instead, ${rem.unreadable} unreadable.`);
  } catch (e) {
    console.error('Stage 6 C/D samples skipped:', e instanceof Error ? e.message : e);
  }
  // F: waivers — stand-in limits (MMGC has not answered 6.192–6.196) and one waiver waiting for the OH.
  try {
    await updateSetting(db, md, 'waivers.limits', { items: ['INTEREST', 'PENAL'], maxShareOfDueBps: 5000, maxPerCustomerYearPaise: P(25_000) }, note);
    await updateSetting(db, md, 'waivers.approvals', { ohMaxPaise: P(5_000) }, note);
    const askers = Object.values(who).filter((p) => p.roles.includes('OPERATIONS') || p.roles.includes('COLLECTION'));
    const gold = await db.select({ id: loans.id }).from(loans)
      .where(and(ne(loans.status, 'CLOSED'), eq(loans.type, 'GOLD'))).limit(40);
    let asked = false;
    for (const g of gold) {
      if (asked) break;
      let interest = 0n;
      try { interest = (await goldLoanDues(db, g.id, todayIST())).due.find((x) => x.bucket === 'INTEREST')?.paise ?? 0n; } catch { continue; }
      if (interest < 400n) continue;
      for (const counter of askers) {
        const w = await requestWaiver(db, counter.actor, { loanId: g.id, interestPaise: (interest / 4n).toString(), penalPaise: '0',
          reason: 'GOODWILL', note: 'Sample: long-standing customer' }).catch(() => null);
        if (!w) continue;
        step(`Waiver ${w.ref}: asked by ${counter.name}, waits for the OH (/approvals); stand-in waiver limits set in Settings`);
        asked = true;
        break;
      }
    }
    if (!asked) step(`Waiver sample skipped: no gold loan with interest due that the counter or a collector may ask on (${gold.length} looked at)`);
  } catch (e) {
    step(`Waiver sample skipped: ${e instanceof Error ? e.message : String(e)}`);
  }
  // E2: recovery — stand-in process (MMGC's legal adviser has not answered 6.150–6.166) and one case opened by the OH on
  // the oldest gold loan, with its first notice recorded.
  try {
    const st = (kind: string, minDaysAfterPrevious = 0) => ({ kind, name: null, minDaysAfterPrevious });
    await updateSetting(db, md, 'recovery.process', { steps: [st('FIRST_NOTICE'), st('SECOND_NOTICE', 15), st('FINAL_NOTICE', 15), st('VALUATION'), st('MD_APPROVAL'), st('SALE', 7), st('SURPLUS_OR_SHORTFALL'), st('CLOSE')] }, note);
    await updateSetting(db, md, 'recovery.opening', { by: 'OH', scope: 'THIS_LOAN' }, note);
    await updateSetting(db, md, 'recovery.noticeDelivery', ['REGISTERED_POST_AD', 'HAND_DELIVERY', 'WHATSAPP'], note);
    await updateSetting(db, md, 'recovery.valuation', { valuers: 'BOTH', reservePriceBps: 9000 }, note);
    await updateSetting(db, md, 'recovery.saleApproval', 'BOTH_MDS', note);
    await updateSetting(db, md, 'recovery.saleRules', { methods: ['AUCTION', 'QUOTES', 'OWN_STOCK'], minBidders: 3, connectedBuyers: 'NEVER' }, note);
    await updateSetting(db, md, 'recovery.proceedsOrder', 'PENAL_INTEREST_PRINCIPAL', note);
    await updateSetting(db, md, 'recovery.afterSale', { surplusRefundDays: 7, shortfall: 'MD_DECIDES' }, note);
    const oh = who.s2!.actor;
    const [oldest] = await db.select({ id: loans.id, subHead: loans.subHead }).from(loans).where(and(ne(loans.status, 'CLOSED'), eq(loans.type, 'GOLD'))).orderBy(loans.loanDate).limit(1);
    if (oldest) {
      const r = await openRecoveryCase(db, oh, { loanId: oldest.id, reason: 'Sample: unpaid long past maturity, customer not reachable' });
      const c = r.cases[0]!;
      await recordRecoveryStep(db, oh, { caseId: c.id, kind: 'FIRST_NOTICE', doneOn: todayIST(), delivery: 'REGISTERED_POST_AD', reference: 'RA000000000IN (sample)' });
      step(`Recovery ${c.ref} on ${oldest.subHead}: opened by the OH, first notice sent (/collection/recovery); stand-in recovery rules set in Settings`);
    }
  } catch (e) {
    step(`Recovery sample skipped: ${e instanceof Error ? e.message : String(e)}`);
  }
}

async function seedTakeovers(who: Record<string, Person>) {
  const md = who.s1!.actor; const oh = who.s2!.actor; const ops = who.s3!.actor; const acc1 = who.s5!.actor; const acc2 = who.s6!.actor;
  // Stage 5 settings: TEST values (MMGC has not answered the takeover questions — every one is an MD setting to set).
  await saveStage5TestSettings(db, md.staffId);
  const s3 = s3FromEnv();
  // Lenders (made-up names): two checked and active with verified accounts, one new and waiting for the OH's check.
  const mk = async (kind: 'BANK' | 'NBFC' | 'PAWN_BROKER', name: string, branchName: string, town: string, hours: number) =>
    (await addLender(db, ops, { kind, name, branchName, town, contactPhone: null, isSource: true, isNewLender: false, usualReleaseHours: hours })).lenderId;
  const kaveri = await mk('NBFC', 'Kaveri Gold Finance (sample)', 'Gandhipuram', 'Coimbatore', 2);
  const valley = await mk('BANK', 'Valley Co-operative Bank (sample)', 'RS Puram', 'Coimbatore', 24);
  const corner = await mk('PAWN_BROKER', 'Corner Pawn Shop (sample)', 'Town Hall', 'Coimbatore', 1);
  await approveLender(db, oh, { lenderId: kaveri, version: 1 });
  await approveLender(db, oh, { lenderId: valley, version: 1 });
  for (const [lenderId, n] of [[kaveri, '502011223344'], [valley, '400099887766']] as const) {
    const { proofFileKey } = await storeLenderAccountProof(s3, acc1, { lenderId, file: { bytes: await receiptPicture('Passbook (sample)', 'n/a', '-', '-'), mime: 'image/png' } });
    const { accountId } = await recordLenderAccount(db, acc1, { kind: 'BANK', lenderId, holderName: 'Lender current account', ifsc: 'SBIN0001234', accountNumber: n, bankName: 'State Bank', proofFileKey });
    await verifyLenderAccount(db, acc2, { accountId });
  }
  step('Lenders: 2 checked with verified bank accounts, 1 new waiting for the OH (Corner Pawn Shop)');
  void corner;

  // Two customers of the counter's branch with KYC marked verified directly (sample only: the demo has no UIDAI key, so the
  // Aadhaar QR cannot be verified here; in the real app KYC is verified through the Customer screens).
  const branchCustomers = await db.select({ id: customers.id, name: customers.fullName }).from(customers).where(eq(customers.branchId, ops.branchId)).limit(6);
  for (const c of branchCustomers) await db.update(customers).set({ riskFlags: [] }).where(eq(customers.id, c.id));
  // Their takeover papers marked "with us" (SL 5#6: no papers, no lender payout) — sample only; in the app staff mark them
  // on the customer's Documents tab.
  for (const c of branchCustomers) {
    for (const list of STAGE5_TEST_CHECKLISTS) {
      await db.insert(customerChecklistItems).values(list.items.map((i) => ({ customerId: c.id, requestType: list.requestType, itemCode: i.code, status: 'WITH_US' as const, markedBy: ops.staffId, markedAt: new Date() })));
    }
  }
  const [grc] = await db.select({ id: concerns.id }).from(concerns).where(eq(concerns.code, 'GRC'));
  const start = (customerId: string) => startTakeover(db, ops, { customerId, branchId: ops.branchId, concernId: grc!.id, expectedOutcome: 'LOAN', referralPartnerId: null, switchReasonCode: 'LOWER_INTEREST', switchReasonNote: null });

  // 1) A draft: two lender loans; one receipt read by the AI (fake reader — made-up figures) waiting for a person to confirm.
  const a = await start(branchCustomers[0]!.id);
  await addLenderLoan(db, ops, { takeoverId: a.takeoverId, lenderId: kaveri, lenderLoanNo: 'KGF/2026/0457', loanDate: '2026-08-02', rateBpsPerMonth: 175, grossMg: 24_500, netMg: 23_800, itemCount: 2, closingPaise: P(98_400), lenderChargesPaise: P(300), jewels: [] });
  const second = await addLenderLoan(db, ops, { takeoverId: a.takeoverId, lenderId: valley, lenderLoanNo: null, loanDate: null, rateBpsPerMonth: null, grossMg: null, netMg: null, itemCount: null, closingPaise: null, lenderChargesPaise: '0', jewels: [] });
  const reader = new FakeAiProvider({ documents: { LENDER_RECEIPT: {
    lenderName: { value: 'Valley Co-operative Bank', confidence: 0.97 }, lenderLoanNo: { value: 'VCB-GL-88213', confidence: 0.71 },
    loanDate: { value: '2026-09-14', confidence: 0.93 }, grossWeightGrams: { value: '31.250', confidence: 0.9 }, netWeightGrams: { value: '30.100', confidence: 0.62 },
    itemCount: { value: '3', confidence: 0.98 }, closingAmountRupees: { value: '142500', confidence: 0.95 },
  } } });
  await storeReceipt(db, s3, ops, { lenderLoanId: second.lenderLoanId, file: { bytes: await receiptPicture('Valley Co-operative Bank', 'VCB-GL-88213', '31.250', '1,42,500'), mime: 'image/png' }, isDuplicate: false, readWithAi: true, ai: reader });
  step(`Takeover ${a.ref}: draft with 2 lender loans; an AI-read receipt waits for confirmation`);

  // 2) Submitted: one lender loan with its receipt confirmed, waiting for the OH's approval.
  const b = await start(branchCustomers[1]!.id);
  const bl = await addLenderLoan(db, ops, { takeoverId: b.takeoverId, lenderId: kaveri, lenderLoanNo: null, loanDate: null, rateBpsPerMonth: 200, grossMg: null, netMg: null, itemCount: null, closingPaise: null, lenderChargesPaise: P(250), jewels: [] });
  const rb = await storeReceipt(db, s3, ops, { lenderLoanId: bl.lenderLoanId, file: { bytes: await receiptPicture('Kaveri Gold Finance', 'KGF/2026/0612', '18.400', '71,000'), mime: 'image/png' }, isDuplicate: false, readWithAi: false, ai: null });
  await confirmReceipt(db, ops, { receiptId: rb.receiptId, lenderLoanNo: 'KGF/2026/0612', loanDate: '2026-10-05', grossMg: 18_400, netMg: 17_900, itemCount: 2, closingPaise: P(71_000), rateBpsPerMonth: 200 });
  const [tb] = await db.select({ version: takeovers.version }).from(takeovers).where(eq(takeovers.id, b.takeoverId));
  await submitTakeover(db, ops, { takeoverId: b.takeoverId, version: tb!.version });
  step(`Takeover ${b.ref}: submitted, waiting for the OH's approval`);

  // Stage 5 B: the OH approves TKO000002's lender loan; S. Karthik pays it from MMGC's bank (transfer slip attached) and
  // V. Priya checks it → the lender is paid, money at risk opens. TKO000003 waits at the check (try it as V. Priya).
  // Demo only: the payment cut-off is moved to 23:59 so the seed runs at any hour (DigitalVetri default 14:00).
  await updateSetting(db, md, 'takeover.operations', { ...(await getSetting(db, 'takeover.operations')), paymentCutoff: '23:59' }, 'Demo: seed at any hour');
  const [mmgcBank] = await db.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(eq(ledgerAccounts.kind, 'BANK')).limit(1);
  const approveAndPrepare = async (takeoverId: string, utr: string) => {
    const [tk] = await db.select({ requestId: takeovers.requestId }).from(takeovers).where(eq(takeovers.id, takeoverId));
    const [rq] = await db.select({ version: requests.version }).from(requests).where(eq(requests.id, tk!.requestId!));
    const lines = await db.select({ id: takeoverLenderLoans.id, lenderId: takeoverLenderLoans.lenderId, closing: takeoverLenderLoans.closingPaise, charges: takeoverLenderLoans.lenderChargesPaise })
      .from(takeoverLenderLoans).where(eq(takeoverLenderLoans.takeoverId, takeoverId));
    await decideTakeoverLines(db, oh, { requestId: tk!.requestId!, expectedVersion: rq!.version, decision: 'APPROVE', reason: null, lines: lines.map((l) => ({ lenderLoanId: l.id, approved: true })) });
    const [acct] = await db.select({ id: lenderPaymentAccounts.id }).from(lenderPaymentAccounts).where(eq(lenderPaymentAccounts.lenderId, lines[0]!.lenderId));
    const { payoutId } = await prepareLenderPayout(db, acc1, {
      lenderLoanId: lines[0]!.id, mode: 'BANK', sourceAccountId: mmgcBank!.id, lenderAccountId: acct!.id, amountPaise: String(lines[0]!.closing! + lines[0]!.charges), reference: utr,
    });
    const { documentId } = await uploadLenderPayoutProof(db, s3, acc1, { payoutId, file: { bytes: await transferSlip(utr, String(Number(lines[0]!.closing! + lines[0]!.charges) / 100), 'Kaveri Gold Finance'), mime: 'image/png' } });
    await attachPayoutProof(db, acc1, { payoutId, expectedVersion: 1, proofDocumentId: documentId });
    return payoutId;
  };
  const paidPayout = await approveAndPrepare(b.takeoverId, 'SBIN526112233');
  await checkLenderPayout(db, acc2, { payoutId: paidPayout, version: 2 });
  step(`Takeover ${b.ref}: approved by the OH, lender paid (prepared by S. Karthik, checked by V. Priya); money at risk open`);

  // Stage 5 C: S. Karthik records Kaveri's confirmation; M. Arun sends D. Ganesh; he collects on his phone (18.420 g against
  // the receipt's 18.400 g — within tolerance); P. Devi re-appraises; M. Arun prepares the loan; V. Priya confirms → booked,
  // money at risk closed. TKO000004 (below) waits for D. Ganesh to collect (sign in as him to try the phone form).
  const runner: Actor = { ...who.s12!.actor, deviceId: newDeviceId() };
  const appraiserP = who.s4!.actor;
  const sendRunner = async (takeoverId: string) => {
    const lines = await db.select({ id: takeoverLenderLoans.id }).from(takeoverLenderLoans).where(eq(takeoverLenderLoans.takeoverId, takeoverId));
    for (const l of lines) await recordLenderConfirmation(db, acc1, { lenderLoanId: l.id, note: 'Lender confirmed by phone' });
    await startCollection(db, ops, { takeoverId, runnerStaffId: runner.staffId, secondStaffId: null });
  };
  await sendRunner(b.takeoverId);
  const lotId = randomUUID();
  const { key: lotPhoto } = await storeCollectionPhoto(db, s3, runner, { takeoverId: b.takeoverId, lotId, file: { bytes: await jewelPhoto('CHAIN', 'Collected lot') } });
  await recordCollection(db, runner, { takeoverId: b.takeoverId, lotId, weighedGrossMg: 18_420, photoKeys: [lotPhoto], weighedOutside: false, clientActionId: null, deviceRecordedAt: null });
  const { appraisalId: ra } = await startReappraisal(db, ops, { takeoverId: b.takeoverId, appraiserStaffId: appraiserP.staffId });
  for (const j of [{ d: 'Chain', c: 'CHAIN', g: 12_400, st: 300 }, { d: 'Bangle', c: 'BANGLE', g: 6_000, st: 0 }] as const) {
    const { jewelId } = await addJewel(db, appraiserP, ra, { description: j.d, category: j.c, grossMg: j.g, stoneMg: j.st, declaredPurityPpt: 916, testedPurityPpt: 916, purityPpt: 916, testMethod: 'XRF', purityOverrideReason: null, huid: null });
    await addJewelPhoto(db, appraiserP, jewelId, { bytes: await jewelPhoto(j.c, j.d), mime: 'image/png' });
  }
  const done = await completeAppraisal(db, appraiserP, ra, await appraisalVersion(ra));
  const grcSchemes = new Set((await db.query.schemes.findMany({ where: (x, { eq: e }) => e(x.concernId, grc!.id), columns: { id: true } })).map((x) => x.id));
  const pick = done.eligibility!.schemes.find((x) => x.eligible && grcSchemes.has(x.schemeId))!;
  const jewelIds = (await db.query.jewels.findMany({ where: (j, { eq: e }) => e(j.appraisalId, ra), columns: { id: true } })).map((j) => j.id);
  const prepared = await convertToLoan(db, ops, { takeoverId: b.takeoverId, appraisalId: ra, jewelIds, schemeId: pick.schemeId, schemeVersion: pick.schemeVersion, extraCashPaise: '0' });
  const conv = await confirmConversion(db, acc2, { conversionDraftId: prepared.conversionId });
  const [newLoan] = await db.select({ subHead: loans.subHead }).from(loans).where(eq(loans.id, conv.loanId!));
  step(`Takeover ${b.ref}: lender confirmed → D. Ganesh collected 18.420 g → P. Devi re-appraised → loan ${newLoan!.subHead} booked (prepared by M. Arun, confirmed by V. Priya); money at risk closed`);
  const c3 = await start(branchCustomers[2]!.id);
  const cl = await addLenderLoan(db, ops, { takeoverId: c3.takeoverId, lenderId: kaveri, lenderLoanNo: 'KGF/2026/0733', loanDate: '2026-09-20', rateBpsPerMonth: 180, grossMg: 15_200, netMg: 14_800, itemCount: 2, closingPaise: P(58_000), lenderChargesPaise: P(200), jewels: [] });
  void cl;
  const [t3] = await db.select({ version: takeovers.version }).from(takeovers).where(eq(takeovers.id, c3.takeoverId));
  await submitTakeover(db, ops, { takeoverId: c3.takeoverId, version: t3!.version });
  await approveAndPrepare(c3.takeoverId, 'SBIN526119988');
  step(`Takeover ${c3.ref}: approved; lender payout prepared by S. Karthik — waits for V. Priya to check it`);
  const c4 = await start(branchCustomers[3]!.id);
  await addLenderLoan(db, ops, { takeoverId: c4.takeoverId, lenderId: kaveri, lenderLoanNo: 'KGF/2026/0801', loanDate: '2026-10-12', rateBpsPerMonth: 190, grossMg: 10_500, netMg: 10_200, itemCount: 1, closingPaise: P(42_000), lenderChargesPaise: P(150), jewels: [] });
  const [t4] = await db.select({ version: takeovers.version }).from(takeovers).where(eq(takeovers.id, c4.takeoverId));
  await submitTakeover(db, ops, { takeoverId: c4.takeoverId, version: t4!.version });
  const p4 = await approveAndPrepare(c4.takeoverId, 'SBIN526117777');
  await checkLenderPayout(db, acc2, { payoutId: p4, version: 2 });
  await sendRunner(c4.takeoverId);
  step(`Takeover ${c4.ref}: lender paid and confirmed; D. Ganesh is sent to collect the gold (receipt 10.500 g)`);
  // Stage 5 D: TKO000005 — paid, confirmed and collected by D. Ganesh; Sunrise Finance (a new lender) funds it: ₹48,000
  // expected in 3 days, the commitment filed, ₹30,000 repaid so far. Try: V. Priya records the rest; then the gold's
  // hand-over to Sunrise (D. Ganesh starts it; another person receives it on their phone) closes it.
  const c5 = await start(branchCustomers[4]!.id);
  await addLenderLoan(db, ops, { takeoverId: c5.takeoverId, lenderId: kaveri, lenderLoanNo: 'KGF/2026/0844', loanDate: '2026-10-20', rateBpsPerMonth: 185, grossMg: 12_000, netMg: 11_600, itemCount: 1, closingPaise: P(47_800), lenderChargesPaise: P(200), jewels: [] });
  const [t5] = await db.select({ version: takeovers.version }).from(takeovers).where(eq(takeovers.id, c5.takeoverId));
  await submitTakeover(db, ops, { takeoverId: c5.takeoverId, version: t5!.version });
  const p5 = await approveAndPrepare(c5.takeoverId, 'SBIN526115555');
  await checkLenderPayout(db, acc2, { payoutId: p5, version: 2 });
  await sendRunner(c5.takeoverId);
  const lot5 = randomUUID();
  const { key: lot5Photo } = await storeCollectionPhoto(db, s3, runner, { takeoverId: c5.takeoverId, lotId: lot5, file: { bytes: await jewelPhoto('BANGLE', 'Collected lot') } });
  await recordCollection(db, runner, { takeoverId: c5.takeoverId, lotId: lot5, weighedGrossMg: 12_010, photoKeys: [lot5Photo], weighedOutside: false, clientActionId: null, deviceRecordedAt: null });
  const { lenderId: sunrise } = await addLender(db, ops, { kind: 'NBFC', name: 'Sunrise Finance (sample new lender)', branchName: 'Race Course', town: 'Coimbatore', contactPhone: null, isSource: false, isNewLender: true, usualReleaseHours: 4 });
  await approveLender(db, oh, { lenderId: sunrise, version: 1 });
  // Billing a funding charge is not built yet (GST waits for the CA): the demo funds with no charge.
  await updateSetting(db, md, 'takeoverFunding.charge', { charge: { kind: 'NONE' }, gstBps: 0 }, 'Demo: funding charge billing not built yet');
  const { fundingId } = await startFunding(db, ops, { takeoverId: c5.takeoverId, newLenderId: sunrise, expectedPaise: P(48_000), expectedOn: addDays(todayIST(), 3) });
  const commitKey = `vault/customers/${branchCustomers[4]!.id}/other/${randomUUID()}.png`;
  const commitBytes = await receiptPicture('Sunrise Finance — commitment (sample)', 'SF/C/0091', '12.000', '48,000');
  await putObject(s3, filesBucket(), commitKey, commitBytes, 'image/png');
  const [commitDoc] = await db.insert(documents).values({ customerId: branchCustomers[4]!.id, type: 'OTHER', category: 'TAKEOVER', s3Key: commitKey, sha256: createHash('sha256').update(commitBytes).digest('hex'), mime: 'image/png', sizeBytes: commitBytes.byteLength, uploadedBy: ops.staffId }).returning({ id: documents.id });
  await recordCommitment(db, ops, { fundingId, documentId: commitDoc!.id });
  const { documentId: slip5 } = await storeFundingProof(db, s3, acc1, { fundingId, file: { bytes: await transferSlip('SUNR77120001', '30000', 'MMGC (from Sunrise Finance)') } });
  await recordFundingRepayment(db, acc1, { fundingId, bankAccountId: mmgcBank!.id, amountPaise: P(30_000), mode: 'BANK', utr: 'SUNR77120001', proofDocumentId: slip5, businessDate: todayIST() });
  step(`Takeover ${c5.ref}: collected; funded by Sunrise Finance (₹48,000 by ${addDays(todayIST(), 3)}), commitment filed, ₹30,000 repaid — the rest and the gold's hand-over are left to try`);
  // Stage 5 E: a takeover running at go-live (paid 12 days ago to Valley Bank), recorded by S. Karthik — waits for the OH.
  await recordOpeningTakeover(db, acc1, {
    customerId: branchCustomers[5]!.id, branchId: ops.branchId, concernId: grc!.id, paidOn: addDays(todayIST(), -12), goldPlace: 'AT_LENDER',
    lines: [{ lenderId: valley, lenderLoanNo: 'VCB-GL-77410', paidPaise: P(65_000), grossMg: 21_300 }],
  });
  step('Takeover running at go-live: ₹65,000 paid to Valley Bank 12 days ago, recorded by S. Karthik — waits for the OH to confirm (/takeovers/opening)');
  await recordEnquiry(db, ops, { customerId: null, branchId: ops.branchId, lenderId: null, lenderName: 'Hill Town Finance (sample)', amountPaise: P(60_000), dropReasonCode: 'GOLD_VALUE_TOO_LOW', note: null });
}

// ---------------------------------------------------------------- Stage 7 · A

/** A plain card picture standing in for a KYC file or a passbook page (made-up). */
async function samplePaper(title: string, line: string): Promise<Uint8Array> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="560"><rect width="900" height="560" fill="#f7f3e8"/>
    <text x="40" y="90" font-size="40" font-family="sans-serif" fill="#1f2a44">${title}</text>
    <text x="40" y="170" font-size="28" font-family="sans-serif" fill="#444">${line}</text>
    <text x="40" y="500" font-size="22" font-family="sans-serif" fill="#a33">SAMPLE — demo data, not a real document</text></svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).jpeg().toBuffer());
}

/**
 * Stage 7 · A: pledging is regulated (PDF §17) and MMGC's advisor has not answered (S7-Q1), so the demo sets stand-in
 * values, marked as such. One institution approved with an approved rate card, one waiting for the MD; one IPM member
 * active (KYC checked, ADD approved by the OH, account verified), one waiting for Compliance.
 */
async function seedFunding(who: Record<string, Person>) {
  const md = who.s1!.actor; const oh = who.s2!.actor; const acc = who.s5!.actor; const compliance = who.s8!.actor; const banker = who.s11!.actor;
  const note = 'Demo: stand-in value for the presentation — not an MMGC decision';
  try {
    await updateSetting(db, md, 'pledging.enabled', { enabled: true, allowedInstitutionTypes: ['BANK', 'NBFC'], advisorNote: 'DEMO STAND-IN — MMGC\'s advisor has not answered yet (S7-Q1)' }, note);
    await updateSetting(db, md, 'ipm.approvals', { ohMaxPaise: P(10_00_000), oneMdMaxPaise: P(50_00_000), cutLimit: 'IMMEDIATE_BY_OH_OR_MD' }, note);
    const bank = await proposeInstitution(db, banker, { type: 'BANK', name: 'Sample Co-operative Bank (demo)', registrationNo: 'DEMO-0001' });
    await approveInstitution(db, md, { institutionId: bank.institutionId });
    await flagInstitution(db, md, { institutionId: bank.institutionId, flag: 'PREFERRED', reason: 'Demo: lowest rate in town' });
    const ib = await addInstitutionBranch(db, banker, { institutionId: bank.institutionId, name: 'RS Puram', town: 'Coimbatore', contactName: 'Branch manager (demo)', contactPhone: '9000000001', mmgcBranchId: banker.branchId });
    const card = await proposeRateCard(db, banker, {
      branchId: ib.branchId, effectiveFrom: todayIST(), note: 'Demo rate card',
      terms: {
        valuation: { method: 'PER_GRAM_BY_PURITY', perGramPaise: { '916': P(5_200), '750': P(4_200) } },
        minPerPledgePaise: P(10_000), maxPerPledgePaise: P(5_00_000), perPersonCapPaise: P(20_00_000), tenuresDays: [90, 180, 365],
        interest: { method: 'SIMPLE_DAILY_365', rateBpsPerYear: 900, minimumDays: 7 }, penalRateBpsPerYear: 200, otherChargesPaise: P(500),
        partRelease: true, earlyReleaseChargeBps: 0, latestPledgeTime: '15:30', latestReleaseTime: '15:00', refusedJewels: ['Stone-studded jewels'],
        marginRule: { maxLoanToValueBps: 7500, topUpDays: 7, ifNotMet: 'AUCTION_NOTICE', note: null },
      },
    });
    await decideRateCard(db, md, { rateCardId: card.rateCardId, decision: 'APPROVE' });
    await proposeInstitution(db, banker, { type: 'NBFC', name: 'Sample Gold Finance Ltd (demo)', registrationNo: 'DEMO-N-0002' });
    step('Funding: Sample Co-operative Bank approved (preferred) with an approved rate card; Sample Gold Finance waits for the MD (/funding/institutions); stand-in pledging settings');

    const s3 = s3FromEnv();
    const file = async (memberId: string, title: string) => (await storeIpmMemberFile(db, s3, banker, { memberId, file: { bytes: await samplePaper(title, 'IPM member (demo)') } })).fileKey;
    const a = await createIpmMember(db, banker, { fullName: 'M. Anitha (demo)', phone: '9000000011', branchId: banker.branchId, standInName: 'M. Kumar (demo)', standInPhone: '9000000012' });
    await setIpmMemberFiles(db, banker, { memberId: a.memberId, kycFileKeys: [await file(a.memberId, 'PAN card'), await file(a.memberId, 'Aadhaar card')], agreementFileKey: await file(a.memberId, 'IPM agreement (signed)') });
    await verifyIpmMemberKyc(db, compliance, { memberId: a.memberId });
    const req = await raiseIpmMemberChange(db, banker, {
      memberId: a.memberId, limits: { outstandingCapPaise: P(8_00_000), perInstitutionCapPaise: P(4_00_000) },
      fee: { type: 'MONTHLY_FIXED', amountPaise: P(2_000), tds: null }, reason: 'Demo: new member for RS Puram pledges',
    });
    await decideStep(db, oh, { requestId: req.requestId, expectedVersion: await versionOf(req.requestId), decision: 'APPROVE' });
    await applyIpmMemberChange(db, banker, { requestId: req.requestId });
    const accnt = await addIpmMemberAccount(db, banker, { memberId: a.memberId, holderName: 'M. Anitha', accountNumber: '900000001234', ifsc: 'SBIN0000001', bankName: 'State Bank of India', proofFileKey: await file(a.memberId, 'Passbook page') });
    await verifyIpmMemberAccount(db, acc, { accountId: accnt.accountId });
    const b = await createIpmMember(db, banker, { fullName: 'P. Ravi (demo)', phone: '9000000021', branchId: banker.branchId });
    await setIpmMemberFiles(db, banker, { memberId: b.memberId, kycFileKeys: [await file(b.memberId, 'PAN card')], agreementFileKey: await file(b.memberId, 'IPM agreement (signed)') });
    step(`Funding: IPM member ${a.ref} active (₹8 lakh, approved by the OH; account verified); ${b.ref} waits for Compliance to check the KYC (/funding/ipm-members)`);
  } catch (e) {
    step(`Funding sample skipped: ${e instanceof Error ? e.message : String(e)}`);
  }
}

// ---------------------------------------------------------------- run

try {
  console.log('MMGC-360 demo seed — made-up data only\n');
  const { md, people, concernIds } = await seedOrganisation();
  await seedSettings(md.actor);
  await seedServicingSettings(md.actor);
  await seedServicingDocuments(md.actor);
  await seedGoldRates(people.s5!.actor, md.actor);
  const schemeIds = await seedSchemes(md.actor, concernIds);
  await seedAgreements(md.actor);
  await importBook(md.actor);
  await seedLoans(people, schemeIds, md.actor, concernIds);
  await seedCustody(people);
  await seedServicing(people, schemeIds);
  await seedTakeovers(people);
  await seedRisk(people);
  await seedFunding(people);

  const order = ['s1', 's2', 's3', 's4', 's15', 's5', 's6', 's8', 's13', 's9'];
  const lines: string[] = [];
  lines.push(`Every demo staff member's PIN: ${PIN}`);
  for (const id of order) {
    const p = people[id]!;
    lines.push('', `${p.name} — ${p.roles.join(', ')}`, `  Mobile: ${p.mobile}`);
    if (p.totpSecret) {
      lines.push(`  2-step secret (type into the authenticator app): ${p.totpSecret}`);
      lines.push(`  otpauth URL: ${totpUri(p.totpSecret, `${p.name} (${p.mobile})`)}`);
    }
  }
  lines.push('', 'Other staff (no 2-step): ' + Object.values(people).filter((p) => !p.totpSecret && !order.includes(p.id)).map((p) => `${p.name} ${p.mobile}`).join(' · '));
  console.log('\n================ SIGN-IN (demo) ================');
  console.log(lines.join('\n'));
  console.log('\nKeep this output private: the secrets above sign in to this demo database.');

  // The presenter's sign-in details, also written to the local, git-ignored LOGIN_FILE.
  const file = LOGIN_FILE;
  // MD (the presenter) and OH (checks the payout live): details plus a QR picture of each 2-step key to scan with the phone.
  mkdirSync(dirname(file), { recursive: true });
  const block = async (p: Person, title: string, account: string, qrName: string) => {
    const uri = totpUri(p.totpSecret!, `${p.name} (${p.mobile})`);
    await QRCode.toFile(join(dirname(file), qrName), uri, { width: 360, margin: 2 });
    chmodSync(join(dirname(file), qrName), 0o600);
    return [
      `## ${title}`, '',
      `- Name: ${p.name}`, `- Mobile: ${p.mobile}`, `- PIN: ${PIN}`, `- 2-step secret: \`${p.totpSecret}\``,
      `- otpauth URL: \`${uri}\``, `- QR picture to scan: \`${join(dirname(file), qrName)}\``, '',
      `Add it to Google Authenticator / Microsoft Authenticator: "+" → "Scan a QR code" (open the QR picture above on this laptop), or "Enter a setup key" → account name "${account}", key = the 2-step secret above, type "Time based".`, '',
    ];
  };
  const doc = [
    '# MMGC-360 presentation — sign-in (local only, never commit)', '',
    `Seeded on ${todayIST()} into \`${new URL(url!).pathname.slice(1)}\`. A re-seed keeps these 2-step secrets (DEMO_NEW_SECRETS=1 makes new ones).`, '',
    ...(await block(people.s1!, 'MD (the presenter)', 'MMGC-360 MD', 'qr-md.png')),
    ...(await block(people.s2!, 'OH (checks the payout live, in a private window)', 'MMGC-360 OH', 'qr-oh.png')),
    '## Everyone else', '', '```', ...lines, '```', '',
  ].join('\n');
  writeFileSync(file, doc, { mode: 0o600 });
  console.log(`\nPresenter sign-in written to ${file} (git-ignored).`);
} finally {
  await pool.end();
}
