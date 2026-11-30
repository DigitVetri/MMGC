/**
 * Writes a synthetic MASTER workbook (made-up people) for the import E2E specs. Run with tsx (exceljs does not load
 * under Playwright's module loader): tsx e2e/build-import-sheet.ts <out.xlsx> <tag> [messy] [firstCid] [followBy]
 * Also writes <out.xlsx>.json with the customers and loans on the sheet.
 */
import { writeFileSync } from 'node:fs';
import { buildXlsx, cleanCustomers, masterRows, type FakeCustomer } from '@mmgc/imports/testing';

const [out, tag, messy, firstCid, followBy] = process.argv.slice(2);
const customers: FakeCustomer[] = cleanCustomers(3, { firstCid: firstCid ? Number(firstCid) : 7001 });
if (followBy) for (const c of customers) for (const l of c.loans) l.followBy = followBy;
if (messy === 'messy') {
  customers[0]!.loans[0]!.pendingPrincipal = 'abc';
  customers[1]!.subtotal = { pendingPrincipal: 1, pendingInt: 1 };
}
const bytes = await buildXlsx([
  { name: 'MASTER', rows: masterRows(customers) },
  { name: 'FOLLOW BY', rows: [['Name', 'Staff', 'Area'], ['x', 'y', 'z']] },
  { name: 'meta', rows: [['tag'], [tag ?? '']], state: 'hidden' },
]);
writeFileSync(out!, bytes);
// What the sheet holds, for specs that check figures to the paisa (the stage 2 journey).
writeFileSync(`${out}.json`, JSON.stringify(customers));
