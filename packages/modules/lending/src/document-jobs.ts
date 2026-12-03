// Owner: 3b track A. The 3b document outbox runner (document_jobs): renders each kind through its track's generator, stores it (storeGeneratedPdf with source), marks done; backoff; documents.generationFailed for Accounts after repeated failures.
// Replace the bodies, keep the signatures (s3b-contracts-report.md appendix). Services (db, actor, input: unknown) validate
// with parseInput; functions that compose into one business transaction take Tx. I6: callers run them inside
// gatedAction's transaction; S3 / PDFs only through the document_jobs outbox.
import { randomBytes } from 'node:crypto';
import {
  and, asc, branches, customerCreditEntries, customers, documentJobs, eq, generatedDocuments, inArray, isNull, loanEvents, lte, payments, sql, staff,
  type Db, type DbOrTx,
} from '@mmgc/db';
import { emiDues, waiverPayloadSchema, type DocumentType } from '@mmgc/domain';
import {
  latestFinalTemplate, loadBranding, putGeneratedPdf, recordGeneratedPdf, renderDataSha256, renderPaymentReceipt, upiPayUri, type PaymentReceiptData,
} from '@mmgc/pdf';
import { completeActionItemsByDedupeKey, createActionItem, errorSummary, getSettingStrict } from '@mmgc/platform';
import { loadEmiLoan } from './emi-loans';
import { goldDues, goldEngineState, servicingLoan } from './servicing-state';

/** One generated document for a job: the store input pieces (the runner renders, stores and marks the job done). */
export interface GeneratedDocument {
  bytes: Uint8Array;
  isDraft: boolean;
  templateVersionId: string | null;
  dataSha256: string;
  /** The staff member the document is filed under (documents.uploaded_by) when the loan has no booker (imported loans). */
  filedBy: string | null;
}

/** A track's generator for one document kind (pure reads + render; no writes — the runner stores the PDF). */
export type DocumentGenerator = (
  db: DbOrTx, job: { kind: string; sourceType: string; sourceId: string; loanId: string | null; customerId: string; createdAt: Date },
) => Promise<GeneratedDocument>;

const GENERATORS = new Map<DocumentType, DocumentGenerator>();

/**
 * For H / the other tracks: registers the generator of a 3b document kind (C closure / part-release slip, B top-up
 * addendum, D purchase documents, E foreclosure quote). Jobs of a kind without a generator wait (they are not failed).
 */
export function registerDocumentGenerator(kind: DocumentType, fn: DocumentGenerator): void {
  GENERATORS.set(kind, fn);
}

/** The kinds that have a generator (H: every kind a 3b service writes to document_jobs must be here). */
export function registeredDocumentKinds(): DocumentType[] {
  return [...GENERATORS.keys()].sort();
}

/** Failed attempts after which Accounts get a My-actions item (the worker keeps retrying). Operational, not money. */
export const DOCUMENT_JOB_ATTEMPTS_BEFORE_ITEM = 3;
/** Backoff after the n-th failure: 1, 2, 4 … minutes, at most an hour. */
const backoffMs = (attempts: number) => Math.min(60, 2 ** Math.max(0, attempts - 1)) * 60_000;

/** Track A: the payment receipt's data (balance after = the engine's figures as of the receipt date, events up to it). */
export async function paymentReceiptData(db: DbOrTx, paymentId: string): Promise<{ data: PaymentReceiptData; language: 'en' | 'ta' }> {
  const [p] = await db.select({
    p: payments, branchName: branches.name, receivedByName: staff.name, language: customers.preferredLanguage,
  }).from(payments)
    .innerJoin(branches, eq(branches.id, payments.branchId)).innerJoin(staff, eq(staff.id, payments.receivedBy))
    .innerJoin(customers, eq(customers.id, payments.customerId))
    .where(eq(payments.id, paymentId));
  if (!p) throw new Error('document-jobs: payment not found');
  const l = await servicingLoan(db, p.p.loanId);
  let balanceAfter: PaymentReceiptData['balanceAfter'] = { principalPaise: 0n, interestPaise: 0n, penalPaise: 0n, totalPaise: 0n };
  let nextDue: PaymentReceiptData['nextDue'] = null;
  if (l.type === 'GOLD') {
    const s = await goldEngineState(db, l);
    let upTo = s.events.find((e) => e.id === p.p.loanEventId)!.seq;
    // H: a settlement payment (closing, renewal under the closing rules, part of one transaction with its CLOSURE) is read
    // with the events of that same transaction up to the CLOSURE — the payment alone over-settles the ordinary dues.
    const after = s.events.filter((e) => e.seq > upTo);
    const run: typeof after = [];
    for (const e of after) {
      if (e.eventDate !== p.p.businessDate || !['PAYMENT', 'ADJUSTMENT_IN', 'RENEWAL', 'CLOSURE'].includes(e.kind)) break;
      run.push(e);
      if (e.kind === 'CLOSURE') { upTo = e.seq; break; }
    }
    const d = goldDues({ ...s, events: s.events.filter((e) => e.seq <= upTo) }, p.p.businessDate, 'ORDINARY');
    balanceAfter = { principalPaise: d.principalPaise, interestPaise: d.interestDuePaise, penalPaise: d.penalDuePaise, totalPaise: d.totalPaise };
    const next = d.detail.items.find((i) => i.unpaidPaise > 0n && i.dueDate !== null);
    if (next) nextDue = { date: next.dueDate, amountPaise: next.unpaidPaise };
  } else {
    // H: an EMI loan's balance after this payment (E's dues with the events up to it — one derivation with the loan page).
    const [ev] = await db.select({ seq: loanEvents.seq }).from(loanEvents).where(eq(loanEvents.id, p.p.loanEventId));
    const s = await loadEmiLoan(db, l.id, { upToSeq: ev!.seq });
    const d = emiDues(s.schedule, s.payments, s.fees, p.p.businessDate, s.config);
    balanceAfter = {
      principalPaise: d.principalOutstandingPaise, interestPaise: d.interestDuePaise, penalPaise: 0n, feesPaise: d.feesPaise,
      totalPaise: d.principalOutstandingPaise + d.interestDuePaise + d.feesPaise, emi: true,
    };
    if (d.totalDuePaise > 0n) nextDue = { date: p.p.businessDate, amountPaise: d.totalDuePaise };
    else if (d.next && d.principalOutstandingPaise > 0n) nextDue = { date: d.next.dueDate, amountPaise: d.next.emiPaise };
  }
  const [credit] = await db.select({ s: sql<string>`coalesce(sum(${customerCreditEntries.deltaPaise}), 0)` }).from(customerCreditEntries)
    .where(and(eq(customerCreditEntries.customerId, p.p.customerId), eq(customerCreditEntries.concernId, p.p.concernId),
      lte(customerCreditEntries.createdAt, p.p.createdAt)));
  // payments.upiVpa is required with no default: unset → the QR is left off with a hint (A-10 / Stage 6).
  const vpa = await getSettingStrict(db, 'payments.upiVpa');
  const branding = await loadBranding(db);
  const upiQr = vpa && nextDue && nextDue.amountPaise > 0n
    ? upiPayUri({ vpa, payeeName: branding.companyName, amountPaise: nextDue.amountPaise, loanNo: l.subHead, receiptNo: p.p.receiptNo })
    : null;
  // Stage 6 · F (DV 6.203): the waiver used with this payment, if any.
  const [wv] = await db.select({ payload: loanEvents.payload }).from(loanEvents)
    .where(and(eq(loanEvents.kind, 'WAIVER'), sql`${loanEvents.payload}->>'paymentId' = ${paymentId}`));
  const waived = wv ? waiverPayloadSchema.parse(wv.payload) : null;
  return {
    language: p.language === 'ta' ? 'ta' : 'en',
    data: {
      kind: 'PAYMENT_RECEIPT', source: { type: 'payment', id: paymentId }, branchName: p.branchName, receiptNo: p.p.receiptNo,
      receiptDate: p.p.businessDate, receivedAt: p.p.receivedAt, receivedByName: p.receivedByName, customer: { name: l.customerName, cid: l.customerCid },
      loanNo: l.subHead, mode: p.p.mode, reference: p.p.reference, amountPaise: p.p.amountPaise,
      split: {
        interestPaise: p.p.interestPaise, penalPaise: p.p.penalPaise, feesPaise: p.p.feesPaise, principalPaise: p.p.principalPaise, excessPaise: p.p.excessPaise,
      },
      excessHandling: p.p.excessHandling, balanceAfter, creditHeldPaise: BigInt(credit?.s ?? '0'), nextDue, upiQr,
      ...(waived ? { waivedPaise: BigInt(waived.interestPaise) + BigInt(waived.penalPaise) } : {}),
    },
  };
}

registerDocumentGenerator('PAYMENT_RECEIPT', async (db, job) => {
  const { data, language } = await paymentReceiptData(db, job.sourceId);
  // The MD's latest FINAL receipt wording in the customer's language (else English); none yet → the fixed layout, DRAFT note.
  const final = await latestFinalTemplate(db, 'PAYMENT_RECEIPT', language);
  const bytes = await renderPaymentReceipt(data, final, { language: final?.language ?? language, draft: false, branding: await loadBranding(db) });
  const [p] = await db.select({ receivedBy: payments.receivedBy }).from(payments).where(eq(payments.id, job.sourceId));
  return {
    bytes, isDraft: false, templateVersionId: final?.id ?? null, dataSha256: renderDataSha256({ data, templateVersionId: final?.id ?? null }),
    filedBy: p?.receivedBy ?? null,
  };
});

const failedKey = (jobId: string) => `documents.generationFailed:${jobId}`;

/** Worker job documents-generate (every minute): generates the pending 3b documents (idempotent per job row). */
export async function runDocumentJobs(db: Db, now: Date = new Date()): Promise<{ done: number; failed: number }> {
  const kinds = [...GENERATORS.keys()];
  if (kinds.length === 0) return { done: 0, failed: 0 };
  const due = await db.select().from(documentJobs)
    .where(and(isNull(documentJobs.doneAt), lte(documentJobs.nextAttemptAt, now), inArray(documentJobs.kind, kinds)))
    .orderBy(asc(documentJobs.nextAttemptAt)).limit(20);
  let done = 0;
  let failed = 0;
  for (const job of due) {
    try {
      await generateDocumentJob(db, job.id);
      done += 1;
    } catch (e) {
      failed += 1;
      const ref = randomBytes(4).toString('hex').toUpperCase();
      const attempts = job.attempts + 1;
      // Name, code and frames only (never the message: it may carry personal data) + the reference Accounts quote to IT.
      console.error('[document-jobs] generation failed', { ref, jobId: job.id, kind: job.kind, attempts, error: errorSummary(e) });
      await db.transaction(async (tx) => {
        await tx.update(documentJobs)
          .set({ attempts, lastFailedAt: now, lastFailureRef: ref, nextAttemptAt: new Date(now.getTime() + backoffMs(attempts)) })
          .where(and(eq(documentJobs.id, job.id), isNull(documentJobs.doneAt)));
        if (attempts >= DOCUMENT_JOB_ATTEMPTS_BEFORE_ITEM) {
          const [c] = await tx.select({ branchId: customers.branchId, cid: customers.cid }).from(customers).where(eq(customers.id, job.customerId));
          await createActionItem(tx, {
            kind: 'documents.generationFailed', assigneeRole: 'ACCOUNTS', branchId: c?.branchId ?? null, entityType: job.sourceType, entityId: job.sourceId,
            href: job.sourceType === 'payment' ? `/payments/${job.sourceId}` : job.loanId ? `/loans/${job.loanId}` : '/',
            params: { kind: job.kind, attempts, ref }, dedupeKey: failedKey(job.id),
          });
        }
      });
    }
  }
  return { done, failed };
}

/**
 * Generates one job's document now (the worker, or "Generate again" on a receipt): render → store the PDF object first →
 * then, in one transaction under a per-job lock, the rows (storeGeneratedPdf's) and the job marked done. A job already done
 * (or a document already filed for its source) is a no-op returning that document.
 */
export async function generateDocumentJob(db: DbOrTx, jobId: string): Promise<{ documentId: string }> {
  const [job] = await db.select().from(documentJobs).where(eq(documentJobs.id, jobId));
  if (!job) throw new Error('document-jobs: job not found');
  if (job.doneAt && job.documentId) return { documentId: job.documentId };
  const gen = GENERATORS.get(job.kind);
  if (!gen) throw new Error(`document-jobs: no generator for ${job.kind}`);
  const existing = async (tx: DbOrTx) => (await tx.select({ id: generatedDocuments.documentId }).from(generatedDocuments)
    .where(and(eq(generatedDocuments.kind, job.kind as never), eq(generatedDocuments.sourceType, job.sourceType), eq(generatedDocuments.sourceId, job.sourceId))))[0]?.id;
  const already = await existing(db);
  const g = already ? null : await gen(db, job);
  const stored = g ? await putGeneratedPdf({
    customerId: job.customerId, loanId: job.loanId, kind: job.kind as never, bytes: g.bytes, templateVersionId: g.templateVersionId, isDraft: g.isDraft,
    dataSha256: g.dataSha256, source: { type: job.sourceType, id: job.sourceId },
  }) : null;
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`document-job:${job.id}`}, 0))`);
    let documentId = await existing(tx);
    // Filed under the person whose action made it (the receiver of a payment); the system generated it.
    const filer = g?.filedBy ? { staffId: g.filedBy, roles: [], branchId: '', ip: null } : null;
    if (!documentId) documentId = (await recordGeneratedPdf(tx, filer, stored!)).documentId;
    await tx.update(documentJobs).set({ doneAt: new Date(), documentId }).where(and(eq(documentJobs.id, job.id), isNull(documentJobs.doneAt)));
    await completeActionItemsByDedupeKey(tx, failedKey(job.id), null);
    return { documentId };
  });
}
