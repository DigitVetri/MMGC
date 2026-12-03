// Owner: 3a track E (PDFs). The signature is the 3a contract.
import sharp from 'sharp';
import {
  and, appraisals, asc, branches, customers, desc, documents, eq, generatedDocuments, isNull, jewels, loanDocumentJobs, loans, lte, payouts,
  requests, schemeVersions, schemes, sql, staff, type Db, type DbOrTx,
} from '@mmgc/db';
import {
  appraisalEligibilitySchema, isUuid, schemeConfigForAccrual, parseStoredSchemeConfig, type CustomerLanguage, type TemplateKind,
} from '@mmgc/domain';
import {
  NONE, NO_FINAL_AGREEMENT_MESSAGE, agreementForBooking, interestRateText, loadBranding, putGeneratedPdf, recordGeneratedPdf, renderAgreement, renderAppraisalSlip, renderDataSha256,
  renderReceipt, templateVersionById, type StoreGeneratedPdfInput, tenureEndDate, tenureText, type AgreementData, type AppraisalSlipData, type PdfJewelLine, type ReceiptData,
} from '@mmgc/pdf';
import { randomBytes } from 'node:crypto';
import {
  NotFoundError, ValidationError, assertCan, can, completeActionItemsByDedupeKey, createActionItem, errorSummary, filesBucket, filesS3,
  getObjectBytes, getSetting, isNoSuchKey, refreshOpenActionItemParams, type Actor,
} from '@mmgc/platform';

/** No printable thumbnail although a photo key exists (renderer prints "Photo could not be printed"). See PdfJewelLine. */
const UNPRINTABLE = new Uint8Array(0);

/**
 * Jewel photo → a small JPEG for the slip (any stored type, incl. WebP; EXIF rotation applied).
 * No key → null ("No photo"). A key whose object is missing, or bytes that cannot be decoded → UNPRINTABLE. Any other
 * storage error (bucket, credentials, network) is rethrown so the whole run fails and is retried, rather than filing a
 * slip without photos that exist.
 */
async function thumbnail(key: string | undefined): Promise<Uint8Array | null> {
  if (!key) return null;
  let bytes: Uint8Array;
  try {
    bytes = await getObjectBytes(await filesS3(), filesBucket(), key);
  } catch (e) {
    if (isNoSuchKey(e)) return UNPRINTABLE;
    throw e;
  }
  try {
    const out = await sharp(bytes, { limitInputPixels: 40_000_000, failOn: 'error' })
      .rotate().resize(240, 240, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 75 }).toBuffer();
    return new Uint8Array(out);
  } catch {
    return UNPRINTABLE;
  }
}

/** Runs `fn` over `items` with at most `limit` running at once, keeping the order. */
async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const nameOf = async (db: DbOrTx, id: string | null): Promise<string> => {
  if (!id) return NONE;
  const [s] = await db.select({ name: staff.name }).from(staff).where(eq(staff.id, id));
  return s?.name ?? NONE;
};

/** Everything the three documents need, read from the booked loan. */
async function gather(db: DbOrTx, loanId: string) {
  const [loan] = await db.select().from(loans).where(eq(loans.id, loanId));
  if (!loan) throw new NotFoundError('This loan was not found.');
  const [customer] = await db.select().from(customers).where(eq(customers.id, loan.customerId));
  if (!customer) throw new NotFoundError('This loan was not found.');
  if (!loan.appraisalId || !loan.schemeId || loan.schemeVersion === null || !loan.loanDate) {
    throw new ValidationError('This loan was not booked through the gold-loan journey, so it has no agreement, slip or receipt to generate.');
  }
  const [appraisal] = await db.select().from(appraisals).where(eq(appraisals.id, loan.appraisalId));
  if (!appraisal || appraisal.rateDate === null || appraisal.totalNetMg === null || appraisal.metalValuePaise === null) {
    throw new ValidationError('This loan’s appraisal is not complete.');
  }
  const [payout] = await db.select().from(payouts)
    .where(and(eq(payouts.loanId, loanId), eq(payouts.status, 'PAID'), eq(payouts.purpose, 'LOAN_DISBURSAL')))
    .orderBy(desc(payouts.checkedAt)).limit(1);
  if (!payout || !payout.checkedAt) throw new ValidationError('This loan has not been paid out yet. Generate its documents after the payout is checked.');
  const [branch] = await db.select({ name: branches.name }).from(branches).where(eq(branches.id, appraisal.branchId));
  const [req] = await db.select({ ref: requests.ref }).from(requests).where(eq(requests.id, payout.requestId));
  if (!req) throw new ValidationError('This loan’s request was not found.');
  const [sv] = await db.select({ name: schemes.name, config: schemeVersions.config }).from(schemeVersions)
    .innerJoin(schemes, eq(schemes.id, schemeVersions.schemeId))
    .where(and(eq(schemeVersions.schemeId, loan.schemeId), eq(schemeVersions.version, loan.schemeVersion)));
  if (!sv) throw new ValidationError('This loan’s scheme version was not found.');
  // A BOOKED loan's documents: chargeable is enough (2 Dec review I1). A rule added after the loan was booked (I-2
  // partMonthAfterByDays) must not stop its agreement, slip or receipt; the terms say that rule is not set yet.
  const terms = schemeConfigForAccrual(parseStoredSchemeConfig(sv.config));
  const language = customer.preferredLanguage as CustomerLanguage;
  // The loan pins the agreement version it was booked with; an older booking without one uses agreementForBooking
  // (recorded on generated_documents.template_version_id either way).
  let template;
  if (loan.agreementTemplateId) {
    template = await templateVersionById(db, loan.agreementTemplateId);
    if (!template || template.kind !== 'LOAN_AGREEMENT') {
      throw new ValidationError('The agreement version this loan was booked with is not a loan agreement. Ask IT to check the loan.');
    }
  } else {
    template = await agreementForBooking(db, language);
    if (!template) throw new ValidationError(NO_FINAL_AGREEMENT_MESSAGE);
  }

  const categories = new Map((await getSetting(db, 'appraisal.jewelCategories')).map((c) => [c.code, c.label]));
  const rows = await db.select().from(jewels).where(eq(jewels.appraisalId, appraisal.id)).orderBy(asc(jewels.lineNo));
  const jewelLines: PdfJewelLine[] = await mapLimit(rows, 4, async (j) => ({
    lineNo: j.lineNo, description: j.description, category: categories.get(j.category) ?? j.category, grossMg: j.grossMg, stoneMg: j.stoneMg,
    netMg: j.netMg, purityPpt: j.purityPpt, testMethod: j.testMethod, huid: j.huid, thumbnail: await thumbnail(j.photoKeys[0]),
  }));
  // The slip states the eligible amount from the appraisal's frozen snapshot; it never prints a made-up figure.
  const elig = appraisalEligibilitySchema.safeParse(appraisal.eligibility);
  const chosen = elig.success
    ? elig.data.schemes.find((s) => s.schemeId === loan.schemeId && s.schemeVersion === loan.schemeVersion) ?? null
    : null;
  if (!chosen || !chosen.eligible || BigInt(chosen.eligiblePaise) <= 0n) {
    throw new ValidationError('The appraisal has no eligibility recorded for this loan’s scheme, so the appraisal slip cannot be printed. Ask IT to check the appraisal.');
  }
  const branchName = branch?.name ?? NONE;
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
    branchName, appraisalId: appraisal.id, requestRef: req.ref, appraisedAt: appraisal.completedAt ?? appraisal.createdAt,
    appraiserName: await nameOf(db, appraisal.appraiserStaffId), customer: { name: customerName, cid: customer.cid }, jewels: jewelLines,
    totalNetMg: appraisal.totalNetMg, metalValuePaise: appraisal.metalValuePaise, goldRateDate: appraisal.rateDate,
    eligiblePaise: BigInt(chosen.eligiblePaise), ltvBps: chosen.ltvBps, schemeName: sv.name, loanSubHead: loan.subHead,
  };
  const receipt: ReceiptData = {
    branchName, payoutId: payout.id, receiptRef: `${req.ref}/${payout.requestRound}`, paidAt: payout.checkedAt, customer: { name: customerName, cid: customer.cid }, loanSubHead: loan.subHead,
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
 * Runs after the booking transaction commits (contract §0). `actor` null = a system run (worker retry); otherwise the
 * actor needs loans.book (OH / Accounts — the payout checker) and the loan's customer in their branch scope. One database transaction with a per-loan advisory lock, so concurrent calls never file duplicates.
 */
export async function generateLoanDocuments(
  db: DbOrTx,
  actor: Actor | null,
  loanId: string,
): Promise<{ agreementDocumentId: string; slipDocumentId: string; receiptDocumentId: string }> {
  // Staff-initiated runs need the booking permission (= the payout checker's); the loan must be in their branch scope.
  if (actor) assertCan(actor, 'loans.book');
  if (!isUuid(loanId)) throw new NotFoundError('This loan was not found.');
  return db.transaction(async (tx) => {
    const [scope] = await tx.select({ branchId: customers.branchId }).from(loans)
      .innerJoin(customers, eq(customers.id, loans.customerId)).where(eq(loans.id, loanId));
    // Unknown, or outside the actor's branch scope: both read as not found (no hint that the loan exists).
    if (!scope || (actor && !can(actor, 'loans.book', { branchId: scope.branchId }))) throw new NotFoundError('This loan was not found.');
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`loan-documents:${loanId}`}, 0))`);
    const existing = new Map<TemplateKind, string>(
      (await tx.select({ kind: generatedDocuments.kind, documentId: generatedDocuments.documentId }).from(generatedDocuments)
        .innerJoin(documents, eq(documents.id, generatedDocuments.documentId))
        .where(eq(documents.loanId, loanId))
        .orderBy(asc(generatedDocuments.generatedAt))).map((r) => [r.kind, r.documentId]),
    );
    const done = async () => {
      // D-7: the outbox row is done and an Accounts reminder about failed attempts closes.
      await tx.update(loanDocumentJobs).set({ doneAt: new Date() }).where(and(eq(loanDocumentJobs.loanId, loanId), isNull(loanDocumentJobs.doneAt)));
      await completeActionItemsByDedupeKey(tx, documentsFailedKey(loanId), actor?.staffId ?? null);
      return {
        agreementDocumentId: existing.get('LOAN_AGREEMENT')!, slipDocumentId: existing.get('APPRAISAL_SLIP')!, receiptDocumentId: existing.get('PAYOUT_RECEIPT')!,
      };
    };
    if (existing.size === 3) return done();

    // I6 rule: render every missing PDF and write it to storage first; the rows (and their audit rows, which take the
    // company-wide audit-chain lock) come last, so no PDF or storage work runs while that lock is held.
    const g = await gather(tx, loanId);
    const branding = await loadBranding(tx);
    const opts = { language: g.language, draft: false, branding };
    const base = { customerId: g.loan.customerId, loanId };
    const inputs: StoreGeneratedPdfInput[] = [];
    if (!existing.has('LOAN_AGREEMENT')) {
      inputs.push({
        ...base, kind: 'LOAN_AGREEMENT', bytes: await renderAgreement(g.agreement, g.template, opts), templateVersionId: g.template.id,
        isDraft: g.template.isDraft, dataSha256: renderDataSha256({ data: g.agreement, templateVersionId: g.template.id }),
      });
    }
    if (!existing.has('APPRAISAL_SLIP')) {
      inputs.push({
        ...base, kind: 'APPRAISAL_SLIP', bytes: await renderAppraisalSlip(g.slip, opts), isDraft: false, appraisalId: g.appraisalId,
        dataSha256: renderDataSha256(g.slip),
      });
    }
    if (!existing.has('PAYOUT_RECEIPT')) {
      inputs.push({
        ...base, kind: 'PAYOUT_RECEIPT', bytes: await renderReceipt(g.receipt, opts), isDraft: false, payoutId: g.payoutId,
        dataSha256: renderDataSha256(g.receipt),
      });
    }
    const objects = [];
    for (const input of inputs) objects.push(await putGeneratedPdf(input));
    for (const o of objects) existing.set(o.input.kind, (await recordGeneratedPdf(tx, actor, o)).documentId);
    return done();
  });
}

const documentsFailedKey = (loanId: string) => `payout.loanDocumentsFailed:${loanId}`;
/** Failed attempts after which Accounts get a My-actions item (the worker keeps retrying). Operational, not money. */
export const LOAN_DOCUMENTS_ATTEMPTS_BEFORE_ITEM = 3;
/** Backoff after the n-th failure: 1, 2, 4 … minutes, at most an hour. */
const backoffMs = (attempts: number) => Math.min(60, 2 ** Math.max(0, attempts - 1)) * 60_000;

/**
 * D-7 worker job: generates the documents of every booked loan whose outbox row (loan_document_jobs, written in the
 * booking transaction) is due and not done. A failure is logged by name + reference only, counted, and retried with
 * backoff; after LOAN_DOCUMENTS_ATTEMPTS_BEFORE_ITEM failures Accounts get 'payout.loanDocumentsFailed' (one per loan; it
 * closes when the documents are generated — by the job or from the loan page's "Generate documents again").
 */
export async function runPendingLoanDocuments(db: Db, now: Date = new Date(), limit = 20): Promise<{ generated: number; failed: number }> {
  const due = await db.select({ loanId: loanDocumentJobs.loanId, attempts: loanDocumentJobs.attempts }).from(loanDocumentJobs)
    .where(and(isNull(loanDocumentJobs.doneAt), lte(loanDocumentJobs.nextAttemptAt, now)))
    .orderBy(asc(loanDocumentJobs.nextAttemptAt)).limit(limit);
  let generated = 0;
  let failed = 0;
  for (const job of due) {
    try {
      await generateLoanDocuments(db, null, job.loanId);
      generated += 1;
    } catch (e) {
      failed += 1;
      const ref = randomBytes(4).toString('hex').toUpperCase();
      const attempts = job.attempts + 1;
      // Security m4: name, code and stack frames (errorSummary — never the message, which may hold personal data), with the
      // reference Accounts quote to IT and the loan id.
      console.error('[loan-documents] generation failed', { ref, loanId: job.loanId, attempts, error: errorSummary(e) });
      await db.transaction(async (tx) => {
        await tx.update(loanDocumentJobs)
          .set({ attempts, lastFailedAt: now, lastFailureRef: ref, nextAttemptAt: new Date(now.getTime() + backoffMs(attempts)) })
          .where(and(eq(loanDocumentJobs.loanId, job.loanId), isNull(loanDocumentJobs.doneAt)));
        if (attempts >= LOAN_DOCUMENTS_ATTEMPTS_BEFORE_ITEM) {
          const [l] = await tx.select({ subHead: loans.subHead, branchId: customers.branchId }).from(loans)
            .innerJoin(customers, eq(customers.id, loans.customerId)).where(eq(loans.id, job.loanId));
          const params = { loan: l?.subHead ?? '', attempts, ref };
          const raised = await createActionItem(tx, {
            kind: 'payout.loanDocumentsFailed', assigneeRole: 'ACCOUNTS', branchId: l?.branchId ?? null, entityType: 'loan', entityId: job.loanId,
            href: `/loans/${job.loanId}`, dedupeKey: documentsFailedKey(job.loanId), params,
          });
          // Already open: keep the one item, with today's attempt count and the newest reference.
          if (!raised) await refreshOpenActionItemParams(tx, documentsFailedKey(job.loanId), params);
        }
      });
    }
  }
  return { generated, failed };
}
