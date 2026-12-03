// Test support: decision Q4 (30 Nov 2026) — a loan is booked only under a FINAL agreement version, so test worlds that
// book publish one (English) the way an MD does. Not exported from the package index.
import { and, desc, documentTemplateVersions, eq, type DbOrTx } from '@mmgc/db';
import { addTemplateVersion } from '@mmgc/pdf';
import type { Actor } from '@mmgc/platform';

export const FINAL_AGREEMENT_BODY = '## Gold loan agreement\n\nLoan {{loanNo}} for {{customerName}}, amount {{principal}}.\n\n{{schemeTerms}}\n\n{{jewelTable}}';

/** Appends a FINAL English LOAN_AGREEMENT version (as an MD); returns its id. */
export async function publishFinalAgreementForTests(db: DbOrTx, md: Actor, language: 'en' | 'ta' = 'en'): Promise<string> {
  const [cur] = await db.select({ version: documentTemplateVersions.version }).from(documentTemplateVersions)
    .where(and(eq(documentTemplateVersions.kind, 'LOAN_AGREEMENT'), eq(documentTemplateVersions.language, language)))
    .orderBy(desc(documentTemplateVersions.version)).limit(1);
  const r = await addTemplateVersion(db, md, { kind: 'LOAN_AGREEMENT', language, body: FINAL_AGREEMENT_BODY, isDraft: false, expectedVersion: cur?.version ?? 0 });
  return r.id;
}
