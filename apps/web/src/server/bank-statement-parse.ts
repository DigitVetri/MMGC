// Stage 8 · B: read a bank statement (Excel .xlsx or CSV) with a column mapping into signed lines (+ in, − out).
import 'server-only';
import { createHash } from 'node:crypto';
import { ValidationError } from '@mmgc/platform';
import { detectFileKind, parseDateCell, parseMoneyCell, readWorkbook, type Cell } from '@mmgc/imports';
import type { BankMapping, ParsedStatementLine } from '@mmgc/ledger';
import { todayIST } from '@mmgc/domain';

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

export function parseBankStatement(bytes: Uint8Array, m: BankMapping): { lines: ParsedStatementLine[]; sha256: string } {
  const kind = detectFileKind(bytes);
  if (kind !== 'xlsx' && kind !== 'csv') throw new ValidationError('Upload the statement as Excel (.xlsx) or CSV. Old .xls files: open in Excel and save as .xlsx.');
  const want = [m.date, m.description, m.reference, m.amount, m.debit, m.credit, m.balance].filter((x): x is string => !!x);
  let cols: Record<string, number> | null = null;
  const lines: ParsedStatementLine[] = [];
  const errors: string[] = [];
  let done = false;
  readWorkbook(bytes, kind, () => (done ? null : {
    row(n: number, cells: (Cell | undefined)[]) {
      if (!cols) {
        const idx: Record<string, number> = {};
        cells.forEach((c, i) => { if (c) idx[norm(c.text)] = i; });
        if (want.every((w) => norm(w) in idx)) cols = Object.fromEntries(want.map((w) => [w, idx[norm(w)]!]));
        return;
      }
      const at = (name: string | null) => (name ? cells[cols![name]!] : undefined);
      const date = parseDateCell(at(m.date), todayIST());
      if (date.status === 'empty' && !at(m.balance)?.text) return; // blank row
      const money = (name: string | null) => { const r = parseMoneyCell(at(name)); return r.status === 'ok' ? r.paise : r.status === 'empty' ? 0n : null; };
      const amount = m.amount ? money(m.amount) : (() => { const dr = money(m.debit); const cr = money(m.credit); return dr === null || cr === null ? null : cr - (dr < 0n ? -dr : dr); })();
      const balance = money(m.balance);
      if (date.status !== 'ok' || amount === null || balance === null) { if (errors.length < 5) errors.push(`row ${n}`); return; }
      if (amount === 0n) return; // an information line (e.g. "Opening balance")
      lines.push({ txnDate: date.iso, description: at(m.description)?.text.trim().slice(0, 500) ?? '', reference: at(m.reference)?.text.trim() || null, amountPaise: amount, balancePaise: balance });
    },
  }));
  done = true;
  if (!cols) throw new ValidationError(`No header row with these columns was found: ${want.join(', ')}. Check the column names (as written in the file).`);
  if (errors.length) throw new ValidationError(`Some rows could not be read (date, amount or balance): ${errors.join(', ')}.`);
  return { lines, sha256: createHash('sha256').update(bytes).digest('hex') };
}
