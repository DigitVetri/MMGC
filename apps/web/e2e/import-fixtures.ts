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
export async function importSheet(tag: string, opts: { messy?: boolean } = {}): Promise<Buffer> {
  const file = `${CACHE_DIR}import-${tag}${opts.messy ? '-messy' : ''}.xlsx`;
  if (!existsSync(file)) {
    mkdirSync(CACHE_DIR, { recursive: true });
    execFileSync(TSX, [SCRIPT, file, tag, opts.messy ? 'messy' : ''], { stdio: 'inherit' });
  }
  return readFileSync(file);
}

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
