// Owner: 3b track B. The documents B's transactions leave in the document_jobs outbox, rendered for A's runner
// (runDocumentJobs → the kind's generator → storeGeneratedPdf): the TOPUP_ADDENDUM of a TOP_UP event (source
// 'loan_event') and the LOAN_AGREEMENT of a renewed loan (source 'loan'). Read-only; the runner stores the result.
import { and, asc, branches, customers, eq, goldRates, jewels, loanEvents, loanGoldRates, loans, requests, schemeVersions, schemes, type DbOrTx } from '@mmgc/db';
import {
  parseStoredSchemeConfig, schemeConfigForAccrual, servicingDues, topUpPayloadSchema, topUpRequestDataSchema, valueGold, type CustomerLanguage,
} from '@mmgc/domain';
import {
  NONE, NO_FINAL_AGREEMENT_MESSAGE, NO_FINAL_TOPUP_ADDENDUM_MESSAGE, interestRateText, loadBranding, renderAgreement, renderDataSha256, renderTopUpAddendum,
  templateVersionById, tenureEndDate, tenureText, topUpAddendumTemplate, type AgreementData, type PdfJewelLine, type StoreGeneratedPdfInput,
  type TopUpAddendumData,
} from '@mmgc/pdf';
import { NotFoundError, ValidationError, getSetting } from '@mmgc/platform';
import { anchorOf, fromEngine } from './topup-renewal-shared';

/** A document_jobs row as B's generators read it. */
export interface DocumentJobSource {
  kind: string;
  sourceType: string;
  sourceId: string;
}

async function loanContext(db: DbOrTx, loanId: string) {
  const [row] = await db.select({ l: loans, c: customers, branchName: branches.name }).from(loans)
    .innerJoin(customers, eq(customers.id, loans.customerId)).innerJoin(branches, eq(branches.id, customers.branchId))
    .where(eq(loans.id, loanId));
  if (!row) throw new NotFoundError('This loan was not found.');
  if (!row.l.schemeId || row.l.schemeVersion === null || !row.l.loanDate) throw new ValidationError('This loan has no scheme, so its document cannot be generated.');
  const [sv] = await db.select({ name: schemes.name, config: schemeVersions.config }).from(schemeVersions).innerJoin(schemes, eq(schemes.id, schemeVersions.schemeId))
    .where(and(eq(schemeVersions.schemeId, row.l.schemeId), eq(schemeVersions.version, row.l.schemeVersion)));
  if (!sv) throw new ValidationError('This loan’s scheme version was not found.');
  const stored = parseStoredSchemeConfig(sv.config);
  return { loan: row.l, customer: row.c, branchName: row.branchName ?? NONE, schemeName: sv.name, stored, terms: schemeConfigForAccrual(stored) };
}

/** TOPUP_ADDENDUM of the TOP_UP event `sourceId` (source type 'loan_event'), from the latest FINAL addendum (Q4 pattern). */
export async function topUpAddendumDocument(db: DbOrTx, job: DocumentJobSource): Promise<StoreGeneratedPdfInput> {
  if (job.kind !== 'TOPUP_ADDENDUM' || job.sourceType !== 'loan_event') throw new ValidationError('This is not a top-up addendum job.');
  const [ev] = await db.select().from(loanEvents).where(eq(loanEvents.id, job.sourceId));
  if (!ev || ev.kind !== 'TOP_UP') throw new NotFoundError('This top-up was not found.');
  const p = topUpPayloadSchema.parse(ev.payload);
  const ctx = await loanContext(db, ev.loanId);
  const [r] = await db.select({ data: requests.data }).from(requests).where(eq(requests.id, p.requestId));
  const d = topUpRequestDataSchema.safeParse(r?.data);
  if (!d.success) throw new ValidationError('This top-up’s request could not be read.');
  const template = await topUpAddendumTemplate(db, ctx.customer.preferredLanguage);
  if (!template) throw new ValidationError(NO_FINAL_TOPUP_ADDENDUM_MESSAGE);
  // The principal just before the top-up, from the engine (events before it, on its date).
  const earlier = await db.select().from(loanEvents).where(eq(loanEvents.loanId, ev.loanId)).orderBy(asc(loanEvents.seq));
  // M2 I-13: an imported loan's figures start from its opening balance (the engine needs its opening anchor).
  const opening = ctx.loan.source === 'IMPORT' ? anchorOf(ctx.loan.openingAnchor, ctx.loan.loanDate) : null;
  const anchor = opening ? { openingAnchor: opening } : {};
  const before = fromEngine(() => servicingDues(earlier.filter((e) => e.seq < ev.seq), ctx.stored, ev.eventDate, anchor)).principalPaise;
  const amount = BigInt(p.amountPaise);
  // m-B2: the rate date the top-up was checked at (its payload's rates), not the approval day's.
  const [rate] = p.goldRateIds.length
    ? await db.select({ rateDate: goldRates.rateDate }).from(goldRates).where(eq(goldRates.id, p.goldRateIds[0]!))
    : [];
  const data: TopUpAddendumData = {
    kind: 'TOPUP_ADDENDUM', source: { type: 'loan_event', id: ev.id }, branchName: ctx.branchName,
    customer: { name: ctx.customer.fullName, cid: ctx.customer.cid },
    loan: { subHead: ctx.loan.subHead, schemeName: ctx.schemeName, terms: ctx.terms, loanDate: ctx.loan.loanDate! },
    topUpDate: ev.eventDate, topUpPaise: amount, interestDeductedPaise: BigInt(p.settled.interestPaise), penalDeductedPaise: BigInt(p.settled.penalPaise),
    netPayoutPaise: BigInt(p.netPayoutPaise), principalBeforePaise: before, principalAfterPaise: before + amount, goldRateDate: rate?.rateDate ?? d.data.rateDate,
    eligiblePaise: BigInt(d.data.eligibleTotalPaise), rules: p.rules,
  };
  const language = ctx.customer.preferredLanguage as CustomerLanguage;
  const bytes = await renderTopUpAddendum(data, template, { language, draft: false, branding: await loadBranding(db) });
  return {
    customerId: ctx.customer.id, loanId: ctx.loan.id, kind: 'TOPUP_ADDENDUM', bytes, templateVersionId: template.id, isDraft: false,
    dataSha256: renderDataSha256(data), source: { type: 'loan_event', id: ev.id },
  };
}

/**
 * LOAN_AGREEMENT of a renewed loan (source type 'loan'): the loan's pinned FINAL agreement version (Q4), its scheme terms,
 * the lot's jewels valued at the new loan's pinned gold rates. A renewed loan has no appraisal or payout, so 3a's
 * generateLoanDocuments (agreement + appraisal slip + payout receipt) does not apply to it.
 */
export async function renewalAgreementDocument(db: DbOrTx, job: DocumentJobSource): Promise<StoreGeneratedPdfInput> {
  if (job.kind !== 'LOAN_AGREEMENT' || job.sourceType !== 'loan') throw new ValidationError('This is not a renewed loan’s agreement job.');
  const ctx = await loanContext(db, job.sourceId);
  if (!ctx.loan.renewedFromLoanId || !ctx.loan.goldLotId) throw new ValidationError('This loan was not made by a renewal.');
  if (!ctx.loan.agreementTemplateId) throw new ValidationError(NO_FINAL_AGREEMENT_MESSAGE);
  const template = await templateVersionById(db, ctx.loan.agreementTemplateId);
  if (!template || template.kind !== 'LOAN_AGREEMENT' || template.isDraft) throw new ValidationError(NO_FINAL_AGREEMENT_MESSAGE);
  const categories = new Map((await getSetting(db, 'appraisal.jewelCategories')).map((c) => [c.code, c.label]));
  const rows = await db.select().from(jewels).where(and(eq(jewels.goldLotId, ctx.loan.goldLotId))).orderBy(asc(jewels.lineNo));
  const kept = rows.filter((j) => j.releasedAt === null);
  const rates = await db.select({ id: goldRates.id, purity: goldRates.purity, rateDate: goldRates.rateDate, ratePaisePerGram: goldRates.ratePaisePerGram })
    .from(loanGoldRates).innerJoin(goldRates, eq(goldRates.id, loanGoldRates.goldRateId)).where(eq(loanGoldRates.loanId, ctx.loan.id));
  const valuation = valueGold(kept, rates);
  const lines: PdfJewelLine[] = kept.map((j, i) => ({
    lineNo: i + 1, description: j.description, category: categories.get(j.category) ?? j.category, grossMg: j.grossMg, stoneMg: j.stoneMg, netMg: j.netMg,
    purityPpt: j.purityPpt, testMethod: j.testMethod, huid: j.huid, thumbnail: null,
  }));
  const data: AgreementData = {
    branchName: ctx.branchName,
    customer: { name: ctx.customer.fullName, cid: ctx.customer.cid, address: [ctx.customer.address, ctx.customer.pincode].filter(Boolean).join(' ') },
    loan: {
      subHead: ctx.loan.subHead, loanDate: ctx.loan.loanDate!, principalPaise: ctx.loan.principalPaise, schemeName: ctx.schemeName,
      interestRateText: interestRateText(ctx.terms), tenureText: tenureText(ctx.terms), tenureEndDate: tenureEndDate(ctx.loan.loanDate!, ctx.terms), terms: ctx.terms,
    },
    gold: { jewels: lines, totalNetMg: valuation.totalNetMg, metalValuePaise: valuation.metalValuePaise, goldRateDate: valuation.rateDate },
  };
  const bytes = await renderAgreement(data, template, { language: ctx.customer.preferredLanguage as CustomerLanguage, draft: false, branding: await loadBranding(db) });
  return {
    customerId: ctx.customer.id, loanId: ctx.loan.id, kind: 'LOAN_AGREEMENT', bytes, templateVersionId: template.id, isDraft: false,
    dataSha256: renderDataSha256(data), source: { type: 'loan', id: ctx.loan.id },
  };
}

/** B's generators by document_jobs kind (A's runner dispatches here; H wires it). */
export const TRACK_B_DOCUMENT_GENERATORS = {
  TOPUP_ADDENDUM: topUpAddendumDocument,
  /** Only for source type 'loan' (a renewed loan); 3a's booked loans keep loan_document_jobs. */
  LOAN_AGREEMENT: renewalAgreementDocument,
} as const;
