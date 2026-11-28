import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const CACHE_DIR = fileURLToPath(new URL('./.auth/', import.meta.url));
const SCRIPT = fileURLToPath(new URL('./build-import-sheet.ts', import.meta.url));
const TSX = fileURLToPath(new URL('../node_modules/.bin/tsx', import.meta.url));

/**
 * A small synthetic MASTER sheet (made-up people). `tag` makes the bytes distinct per journey. Built once by a tsx
 * script and cached on disk (git-ignored): a freshly written .xlsx carries new timestamps, and a file is recognised by
 * its hash, so the same tag must give the same bytes.
 */
export async function importSheet(tag: string, opts: SheetOptions = {}): Promise<Buffer> {
  return readFileSync(sheetFile(tag, opts));
}

export interface SheetOptions {
  messy?: boolean;
  /** CID of the first customer (default 7001); journeys that commit need their own range. */
  firstCid?: number;
  /** "Follow by" on every loan (default DHEEPAK, which import.spec links as an alias). */
  followBy?: string;
}

export interface SheetLoan { type?: string; subHead: string; pendingPrincipal?: number; pendingInt?: number }
export interface SheetCustomer { cid: string; name: string; loans: SheetLoan[] }

/** The customers and loans written on that sheet. */
export function sheetCustomers(tag: string, opts: SheetOptions = {}): SheetCustomer[] {
  return JSON.parse(readFileSync(`${sheetFile(tag, opts)}.json`, 'utf8')) as SheetCustomer[];
}

function sheetFile(tag: string, opts: SheetOptions): string {
  const file = `${CACHE_DIR}import-${tag}${opts.messy ? '-messy' : ''}.xlsx`;
  if (!existsSync(file) || !existsSync(`${file}.json`)) {
    mkdirSync(CACHE_DIR, { recursive: true });
    execFileSync(TSX, [SCRIPT, file, tag, opts.messy ? 'messy' : '', String(opts.firstCid ?? ''), opts.followBy ?? ''], { stdio: 'inherit' });
  }
  return file;
}

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
