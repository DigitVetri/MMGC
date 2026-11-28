// Owner: 3a track E (PDFs). The signature is the 3a contract.
import sharp from 'sharp';
import {
  and, appraisals, asc, branches, customers, desc, documents, eq, generatedDocuments, jewels, loans, payouts, schemeVersions, schemes, sql, staff,
  type Db, type DbOrTx,
} from '@mmgc/db';
import {
  appraisalEligibilitySchema, assertBookableSchemeConfig, isUuid, parseStoredSchemeConfig, type CustomerLanguage, type TemplateKind,
} from '@mmgc/domain';
import {
  currentTemplate, interestRateText, loadBranding, renderAgreement, renderAppraisalSlip, renderDataSha256, renderReceipt, storeGeneratedPdf,
  templateVersionById, tenureEndDate, tenureText, type AgreementData, type AppraisalSlipData, type PdfJewelLine, type ReceiptData,
} from '@mmgc/pdf';
import { NotFoundError, ValidationError, assertCan, filesBucket, getObjectBytes, getSetting, s3FromEnv, type Actor } from '@mmgc/platform';

/** Jewel photo → a small JPEG for the slip (any stored type, incl. WebP; EXIF rotation applied). Null when it cannot be read. */
async function thumbnail(key: string | undefined): Promise<Uint8Array | null> {
  if (!key) return null;
  try {
    const bytes = await getObjectBytes(s3FromEnv(), filesBucket(), key);
    return new Uint8Array(await sharp(bytes).rotate().resize(240, 240, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 75 }).toBuffer());
  } catch {
    // A missing or unreadable photo must not block the loan's documents; the slip says there is no printable photo.
    return null;
  }
}

const nameOf = async (db: DbOrTx, id: string | null): Promise<string> => {
  if (!id) return '—';
  const [s] = await db.select({ name: staff.name }).from(staff).where(eq(staff.id, id));
  return s?.name ?? '—';
};

/** Everything the three documents need, read from the booked loan. */
async function gather(db: DbOrTx, loanId: string) {
  const [loan] = await db.select().from(loans).where(eq(loans.id, loanId));
  if (!loan) throw new NotFoundError('This loan was not found.');
  if (!loan.appraisalId || !loan.schemeId || loan.schemeVersion === null || !loan.loanDate) {
    throw new ValidationError('This loan was not booked through the gold-loan journey, so it has no agreement, slip or receipt to generate.');
  }
  const [customer] = await db.select().from(customers).where(eq(customers.id, loan.customerId));
  const [appraisal] = await db.select().from(appraisals).where(eq(appraisals.id, loan.appraisalId));
  if (!customer || !appraisal || appraisal.rateDate === null || appraisal.totalNetMg === null || appraisal.metalValuePaise === null) {
    throw new ValidationError('This loan’s appraisal is not complete.');
  }
  const [payout] = await db.select().from(payouts)
    .where(and(eq(payouts.loanId, loanId), eq(payouts.status, 'PAID'), eq(payouts.purpose, 'LOAN_DISBURSAL')))
    .orderBy(desc(payouts.checkedAt)).limit(1);
  if (!payout || !payout.checkedAt) throw new ValidationError('This loan has not been paid out yet. Generate its documents after the payout is checked.');
  const [branch] = await db.select({ name: branches.name }).from(branches).where(eq(branches.id, appraisal.branchId));
  const [sv] = await db.select({ name: schemes.name, config: schemeVersions.config }).from(schemeVersions)
    .innerJoin(schemes, eq(schemes.id, schemeVersions.schemeId))
    .where(and(eq(schemeVersions.schemeId, loan.schemeId), eq(schemeVersions.version, loan.schemeVersion)));
  if (!sv) throw new ValidationError('This loan’s scheme version was not found.');
  const terms = assertBookableSchemeConfig(parseStoredSchemeConfig(sv.config));
  const language = customer.preferredLanguage as CustomerLanguage;
  // The loan pins the agreement version it was booked with; an older booking without one uses the current version
  // (recorded on generated_documents.template_version_id either way).
  const template = (loan.agreementTemplateId ? await templateVersionById(db, loan.agreementTemplateId) : null)
    ?? await currentTemplate(db, 'LOAN_AGREEMENT', language);
  if (!template) throw new ValidationError('There is no loan agreement template. Ask an MD to add one in Document templates.');

  const categories = new Map((await getSetting(db, 'appraisal.jewelCategories')).map((c) => [c.code, c.label]));
  const rows = await db.select().from(jewels).where(eq(jewels.appraisalId, appraisal.id)).orderBy(asc(jewels.lineNo));
  const jewelLines: PdfJewelLine[] = await Promise.all(rows.map(async (j) => ({
    lineNo: j.lineNo, description: j.description, category: categories.get(j.category) ?? j.category, grossMg: j.grossMg, stoneMg: j.stoneMg,
    netMg: j.netMg, purityPpt: j.purityPpt, testMethod: j.testMethod, huid: j.huid, thumbnail: await thumbnail(j.photoKeys[0]),
  })));
  const elig = appraisalEligibilitySchema.safeParse(appraisal.eligibility);
  const chosen = elig.success
    ? elig.data.schemes.find((s) => s.schemeId === loan.schemeId && s.schemeVersion === loan.schemeVersion) ?? null
    : null;
  const branchName = branch?.name ?? '—';
  const customerName = customer.fullName;
  const endDate = tenureEndDate(loan.loanDate, terms);

  const agreement: AgreementData = {
    branchName,
    customer: { name: customerName, cid: customer.cid, address: [customer.address, customer.pincode].filter(Boolean).join(' ') },
    loan: {
      subHead: loan.subHead, loanDate: loan.loanDate, principalPaise: loan.principalPaise, schemeName: sv.name,
      interestRateText: interestRateText(terms), tenureText: tenureText(terms), tenureEndDate: endDate, terms,
    },
    gold: { jewels: jewelLines, totalNetMg: appraisal.totalNetMg, metalValuePaise: appraisal.metalValuePaise, goldRateDate: appraisal.rateDate },
  };
  const slip: AppraisalSlipData = {
    branchName, appraisalId: appraisal.id, appraisedAt: appraisal.completedAt ?? appraisal.createdAt,
    appraiserName: await nameOf(db, appraisal.appraiserStaffId), customer: { name: customerName, cid: customer.cid }, jewels: jewelLines,
    totalNetMg: appraisal.totalNetMg, metalValuePaise: appraisal.metalValuePaise, goldRateDate: appraisal.rateDate,
    eligiblePaise: chosen ? BigInt(chosen.eligiblePaise) : 0n, ltvBps: chosen?.ltvBps ?? null, schemeName: sv.name, loanSubHead: loan.subHead,
  };
  const receipt: ReceiptData = {
    branchName, payoutId: payout.id, paidAt: payout.checkedAt, customer: { name: customerName, cid: customer.cid }, loanSubHead: loan.subHead,
    amountPaise: payout.amountPaise, mode: payout.mode, reference: payout.reference,
    preparedByName: await nameOf(db, payout.preparedBy), checkedByName: await nameOf(db, payout.checkedBy),
  };
  return { loan, language, template, agreement, slip, receipt, appraisalId: appraisal.id, payoutId: payout.id };
}

/**
 * After booking: gathers the loan, appraisal, jewels (thumbnails), payout and branding, renders the agreement (the
 * loan's pinned template version), appraisal slip and payout receipt (@mmgc/pdf), and stores each with
 * storeGeneratedPdf (documents linked to the loan; categories LOAN_AGREEMENT / GOLD / PAYMENT). Idempotent per loan
 * and kind (a second call returns the existing documents).
 *
 * Runs after the booking transaction commits (contract §0). `actor` null = a system run; otherwise the actor needs
 * loans.view. One database transaction with a per-loan advisory lock, so concurrent calls never file duplicates.
 */
export async function generateLoanDocuments(
  db: Db,
  actor: Actor | null,
  loanId: string,
): Promise<{ agreementDocumentId: string; slipDocumentId: string; receiptDocumentId: string }> {
  if (actor) assertCan(actor, 'loans.view');
  if (!isUuid(loanId)) throw new NotFoundError('This loan was not found.');
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`loan-documents:${loanId}`}, 0))`);
    const existing = new Map<TemplateKind, string>(
      (await tx.select({ kind: generatedDocuments.kind, documentId: generatedDocuments.documentId }).from(generatedDocuments)
        .innerJoin(documents, eq(documents.id, generatedDocuments.documentId))
        .where(eq(documents.loanId, loanId))
        .orderBy(asc(generatedDocuments.generatedAt))).map((r) => [r.kind, r.documentId]),
    );
    const done = () => ({
      agreementDocumentId: existing.get('LOAN_AGREEMENT')!, slipDocumentId: existing.get('APPRAISAL_SLIP')!, receiptDocumentId: existing.get('PAYOUT_RECEIPT')!,
    });
    if (existing.size === 3) return done();

    const g = await gather(tx, loanId);
    const branding = await loadBranding(tx);
    const opts = { language: g.language, draft: false, branding };
    const base = { customerId: g.loan.customerId, loanId };
    if (!existing.has('LOAN_AGREEMENT')) {
      const bytes = await renderAgreement(g.agreement, g.template, opts);
      const r = await storeGeneratedPdf(tx, actor, {
        ...base, kind: 'LOAN_AGREEMENT', bytes, templateVersionId: g.template.id, isDraft: g.template.isDraft,
        dataSha256: renderDataSha256({ data: g.agreement, templateVersionId: g.template.id }),
      });
      existing.set('LOAN_AGREEMENT', r.documentId);
    }
    if (!existing.has('APPRAISAL_SLIP')) {
      const bytes = await renderAppraisalSlip(g.slip, opts);
      const r = await storeGeneratedPdf(tx, actor, { ...base, kind: 'APPRAISAL_SLIP', bytes, isDraft: false, appraisalId: g.appraisalId, dataSha256: renderDataSha256(g.slip) });
      existing.set('APPRAISAL_SLIP', r.documentId);
    }
    if (!existing.has('PAYOUT_RECEIPT')) {
      const bytes = await renderReceipt(g.receipt, opts);
      const r = await storeGeneratedPdf(tx, actor, { ...base, kind: 'PAYOUT_RECEIPT', bytes, isDraft: false, payoutId: g.payoutId, dataSha256: renderDataSha256(g.receipt) });
      existing.set('PAYOUT_RECEIPT', r.documentId);
    }
    return done();
  });
}
