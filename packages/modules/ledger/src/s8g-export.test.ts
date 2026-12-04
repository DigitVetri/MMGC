// Stage 8 · G — Tally Prime XML (golden for one voucher: debit = Yes with a negative amount, credit = No with a positive one;
// escaping; numbers kept), then on a real database: the export needs the company name and every account mapped; vouchers
// carry MMGC-360's numbers; trial balance totals agree; P&L = income − expense; the export is in the audit trail.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLog, eq } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { tallyVouchersXml, todayIST } from '@mmgc/domain';
import { ForbiddenError, updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import { buildTallyExport, ensureAccount, post, profitAndLoss, setTallyMapping, tallyMappingList, trialBalanceAsOf } from './index';

describe('Stage 8 · G — Tally voucher XML', () => {
  it('golden: one balanced journal voucher', () => {
    const xml = tallyVouchersXml('MMGC & Co', [{ number: '42', date: '2026-12-04', narration: 'Rent <Dec>', lines: [{ ledger: 'Rent', side: 'DR', amountPaise: 1_234_550n }, { ledger: 'Cash', side: 'CR', amountPaise: 1_234_550n }] }]);
    expect(xml).toBe(`<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
 <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
 <BODY>
  <IMPORTDATA>
   <REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>MMGC &amp; Co</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC>
   <REQUESTDATA>
    <TALLYMESSAGE xmlns:UDF="TallyUDF">
     <VOUCHER VCHTYPE="Journal" ACTION="Create">
      <DATE>20261204</DATE>
      <VOUCHERTYPENAME>Journal</VOUCHERTYPENAME>
      <VOUCHERNUMBER>42</VOUCHERNUMBER>
      <NARRATION>Rent &lt;Dec&gt;</NARRATION>
      <ALLLEDGERENTRIES.LIST>
       <LEDGERNAME>Rent</LEDGERNAME>
       <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
       <AMOUNT>-12345.50</AMOUNT>
      </ALLLEDGERENTRIES.LIST>
      <ALLLEDGERENTRIES.LIST>
       <LEDGERNAME>Cash</LEDGERNAME>
       <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
       <AMOUNT>12345.50</AMOUNT>
      </ALLLEDGERENTRIES.LIST>
     </VOUCHER>
    </TALLYMESSAGE>
   </REQUESTDATA>
  </IMPORTDATA>
 </BODY>
</ENVELOPE>
`);
    expect(() => tallyVouchersXml('X', [{ number: '1', date: '2026-12-04', narration: '', lines: [{ ledger: 'A', side: 'DR', amountPaise: 2n }, { ledger: 'B', side: 'CR', amountPaise: 1n }] }])).toThrow(/does not balance/);
  });
});

let t: TestDb;
let md: TestStaff; let acc: TestStaff; let ops: TestStaff;
let branchId: string; const ids: Record<string, string> = {};
const today = todayIST();

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await seedBranch(t.db)).id;
  [md, acc, ops] = await Promise.all([makeStaff(t.db, { roles: ['MD'], name: 'MD One' }), makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts One' }), makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Ops One' })]);
  for (const [code, name, type, kind] of [['CASH:G', 'Branch cash', 'ASSET', 'CASH'], ['OPENING:G', 'Capital', 'EQUITY', 'OTHER'], ['FEES:G', 'Processing fees', 'INCOME', 'OTHER'], ['RENT:G', 'Rent', 'EXPENSE', 'OTHER']] as const) {
    ids[code] = (await ensureAccount(t.db, { code, name, type, kind, ...(kind === 'CASH' ? { branchId } : {}) })).id;
  }
  const p = (entries: { accountCode: string; side: 'DR' | 'CR'; amountPaise: bigint }[], narration: string) => t.db.transaction((tx) => post(tx, md.actor, { kind: 'OPENING_BALANCE', businessDate: today, branchId, source: { type: 'test', id: randomUUID() }, narration, entries }));
  await p([{ accountCode: 'CASH:G', side: 'DR', amountPaise: 10_000_000n }, { accountCode: 'OPENING:G', side: 'CR', amountPaise: 10_000_000n }], 'Capital in');
  await p([{ accountCode: 'CASH:G', side: 'DR', amountPaise: 500_000n }, { accountCode: 'FEES:G', side: 'CR', amountPaise: 500_000n }], 'Fees collected');
  await p([{ accountCode: 'RENT:G', side: 'DR', amountPaise: 300_000n }, { accountCode: 'CASH:G', side: 'CR', amountPaise: 300_000n }], 'Rent paid');
}, 120_000);
afterAll(async () => { await t?.drop(); });

describe('Stage 8 · G — export and statements on a real database', () => {
  it('needs the company name and every account mapped; then vouchers with MMGC numbers; the export is recorded', async () => {
    await expect(buildTallyExport(t.db, ops.actor, { from: today, to: today })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(buildTallyExport(t.db, acc.actor, { from: today, to: today })).rejects.toThrow(/Tally company name/);
    await updateSetting(t.db, md.actor, 'tally.export', { companyName: 'MMGC Gold Loans' });
    await setTallyMapping(t.db, acc.actor, { accountId: ids['CASH:G']!, tallyLedger: 'Cash-in-hand Coimbatore' });
    await expect(buildTallyExport(t.db, acc.actor, { from: today, to: today })).rejects.toThrow(/Map Capital, Processing fees, Rent to a Tally ledger first/);
    await expect(setTallyMapping(t.db, md.actor, { accountId: ids['RENT:G']!, tallyLedger: 'Rent' })).rejects.toBeInstanceOf(ForbiddenError);
    for (const [c, l] of [['OPENING:G', 'Capital Account'], ['FEES:G', 'Processing Fee Income'], ['RENT:G', 'Rent']] as const) await setTallyMapping(t.db, acc.actor, { accountId: ids[c]!, tallyLedger: l });
    expect((await tallyMappingList(t.db, md.actor)).every((r) => r.tally_ledger)).toBe(true);
    const r = await buildTallyExport(t.db, md.actor, { from: today, to: today });
    expect(r.vouchers).toBe(3);
    expect(r.xml).toContain('<SVCURRENTCOMPANY>MMGC Gold Loans</SVCURRENTCOMPANY>');
    expect(r.xml).toContain('<LEDGERNAME>Processing Fee Income</LEDGERNAME>');
    expect(r.xml.match(/<VOUCHER /g)).toHaveLength(3);
    expect(await t.db.select().from(auditLog).where(eq(auditLog.action, 'tally.exported'))).toHaveLength(1);
  });

  it('trial balance totals agree; P&L = ₹5,000 fees − ₹3,000 rent = ₹2,000', async () => {
    const tb = await trialBalanceAsOf(t.db, md.actor, today);
    expect(tb.debit).toBe(tb.credit);
    expect(tb.debit).toBe(10_500_000n); // cash ₹1,02,000 + rent ₹3,000 = capital ₹1,00,000 + fees ₹5,000
    const pl = await profitAndLoss(t.db, acc.actor, { from: today, to: today });
    expect(pl).toMatchObject({ incomePaise: 500_000n, expensePaise: 300_000n, netPaise: 200_000n });
  });
});
