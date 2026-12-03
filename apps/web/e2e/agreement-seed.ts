// Decision Q4 (30 Nov 2026): a loan is booked only under a FINAL loan agreement, so the specs that book a loan make sure
// one exists, as an MD would publish it (English). Test wording, not MMGC's legal text.
import { and, desc, documentTemplateVersions, eq, type Db } from '@mmgc/db';

const BODY = '## Gold loan agreement (E2E test wording)\n\nLoan {{loanNo}} for {{customerName}}, amount {{principal}}.\n\n{{schemeTerms}}\n\n{{jewelTable}}';

/** Publishes a FINAL English agreement unless one exists (two specs at once: the version key decides, then re-check). */
export async function ensureFinalAgreement(db: Db, mdId: string): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const rows = await db.select({ version: documentTemplateVersions.version, isDraft: documentTemplateVersions.isDraft })
      .from(documentTemplateVersions)
      .where(and(eq(documentTemplateVersions.kind, 'LOAN_AGREEMENT'), eq(documentTemplateVersions.language, 'en')))
      .orderBy(desc(documentTemplateVersions.version));
    if (rows.some((r) => !r.isDraft)) return;
    await db.insert(documentTemplateVersions).values({
      kind: 'LOAN_AGREEMENT', language: 'en', version: (rows[0]?.version ?? 0) + 1, body: BODY, isDraft: false, note: 'E2E final wording', createdBy: mdId,
    }).onConflictDoNothing();
  }
}
