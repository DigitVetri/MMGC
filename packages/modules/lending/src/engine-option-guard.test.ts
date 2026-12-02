// 2 Dec review m1: the engine's `partMonthAfterByDays` OPTION (AccrueOptions / ServicingOptions / RenewalInput /
// LoanBalanceInput) exists for engine tests only — the I-2 rule comes from the pinned scheme version (no default). A
// service passing it would quietly supply a default exactly when the scheme lacks the rule. This test fails if any
// production file outside @mmgc/domain mentions it, except the files that read or write the SCHEME FIELD of that name.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '../../../..');
const SCAN = ['packages/modules', 'apps/web/src', 'apps/worker/src'];
/** Read / write the scheme field (editor, agreement wording, loan-page rules, the PDF sample config, a comment). */
const SCHEME_FIELD_FILES = new Set([
  'apps/web/src/app/(app)/admin/schemes/scheme-editor-model.ts',
  'apps/web/src/app/(app)/admin/schemes/scheme-form.tsx',
  'apps/web/src/app/(app)/loans/scheme-rule-rows.ts',
  'packages/modules/lending/src/loan-documents.ts',
  'packages/modules/pdf/src/sample.ts',
  'packages/modules/pdf/src/terms.ts',
]);

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next' || name === 'dist') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* files(p);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) && !p.includes('/testing/')) yield p;
  }
}

describe('engine option partMonthAfterByDays (tests only)', () => {
  it('no production service passes it: the rule is read from the scheme version', () => {
    const offenders: string[] = [];
    for (const d of SCAN) {
      for (const f of files(join(ROOT, d))) {
        const rel = relative(ROOT, f);
        if (!SCHEME_FIELD_FILES.has(rel) && readFileSync(f, 'utf8').includes('partMonthAfterByDays')) offenders.push(rel);
      }
    }
    expect(offenders).toEqual([]);
  });
});
