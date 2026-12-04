// Stage 8 · G — accounting export (PDF §13.1 "Accounting export: journal entries in the format MMGC's accountant uses (for
// example, Tally)"; decision 28 Nov: Tally Prime XML + a generic Excel journal; the CA confirms the format).
import { z } from 'zod';

/** tally.export (REQUIRED, set with the CA): the Tally company the vouchers import into (must match exactly). */
export const tallyExportSchema = z.object({ companyName: z.string().trim().min(1).max(120) }).strict();
export type TallyExport = z.infer<typeof tallyExportSchema>;

export interface TallyVoucher {
  /** MMGC-360's transaction number, kept as the voucher number (DV 8.051). */
  number: string;
  date: string; // YYYY-MM-DD
  narration: string;
  lines: { ledger: string; side: 'DR' | 'CR'; amountPaise: bigint }[];
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
  // Characters XML 1.0 cannot carry.
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
const rupees = (p: bigint) => `${p < 0n ? '-' : ''}${(p < 0n ? -p : p) / 100n}.${String((p < 0n ? -p : p) % 100n).padStart(2, '0')}`;

/**
 * Tally Prime "Import Data" XML of Journal vouchers. In Tally a debit line is ISDEEMEDPOSITIVE=Yes with a negative AMOUNT;
 * a credit is No with a positive AMOUNT. Each voucher must balance.
 */
export function tallyVouchersXml(companyName: string, vouchers: readonly TallyVoucher[]): string {
  const out: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<ENVELOPE>',
    ' <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>',
    ' <BODY>',
    '  <IMPORTDATA>',
    `   <REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>${esc(companyName)}</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC>`,
    '   <REQUESTDATA>',
  ];
  for (const v of vouchers) {
    const dr = v.lines.filter((l) => l.side === 'DR').reduce((s, l) => s + l.amountPaise, 0n);
    const cr = v.lines.filter((l) => l.side === 'CR').reduce((s, l) => s + l.amountPaise, 0n);
    if (dr !== cr) throw new Error(`Voucher ${v.number} does not balance`);
    out.push(
      '    <TALLYMESSAGE xmlns:UDF="TallyUDF">',
      '     <VOUCHER VCHTYPE="Journal" ACTION="Create">',
      `      <DATE>${v.date.replace(/-/g, '')}</DATE>`,
      '      <VOUCHERTYPENAME>Journal</VOUCHERTYPENAME>',
      `      <VOUCHERNUMBER>${esc(v.number)}</VOUCHERNUMBER>`,
      `      <NARRATION>${esc(v.narration)}</NARRATION>`,
    );
    for (const l of v.lines) {
      out.push(
        '      <ALLLEDGERENTRIES.LIST>',
        `       <LEDGERNAME>${esc(l.ledger)}</LEDGERNAME>`,
        `       <ISDEEMEDPOSITIVE>${l.side === 'DR' ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>`,
        `       <AMOUNT>${rupees(l.side === 'DR' ? -l.amountPaise : l.amountPaise)}</AMOUNT>`,
        '      </ALLLEDGERENTRIES.LIST>',
      );
    }
    out.push('     </VOUCHER>', '    </TALLYMESSAGE>');
  }
  out.push('   </REQUESTDATA>', '  </IMPORTDATA>', ' </BODY>', '</ENVELOPE>', '');
  return out.join('\n');
}
