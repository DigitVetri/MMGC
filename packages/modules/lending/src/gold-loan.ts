// Owner: 3a track F (Gold-loan journey). Replace the body, keep the signature.
import { z } from 'zod';
import {
  alias, and, appraisals, branches, customers, desc, documents, eq, inArray, isNull, jewels, requests, schemeVersions, schemes, sql, staff,
  count, type Db, type DbOrTx,
} from '@mmgc/db';
import {
  CHECKLIST_STATUSES, appraisalEligibilitySchema, appraisalValuationSchema, goldLoanRequestDataSchema, isBookableSchemeConfig, isUuid,
  parseStoredSchemeConfig, positivePaiseString, type AppraisalEligibilitySnapshot, type AppraisalStatus, type AppraisalValuationSnapshot,
  type ChecklistStatus, type DocumentType, type GoldLoanRequestData,
} from '@mmgc/domain';
import {
  NotFoundError, ValidationError, assertCan, branchScope, getSetting, parseInput, type Actor,
} from '@mmgc/platform';
import { cancelRequest, raiseRequest, resubmitRequest } from '@mmgc/workflow';
import { freeAppraisal } from './appraisal';

/** The settings `documents.checklists` entry the journey uses. */
export const GOLD_LOAN_CHECKLIST_TYPE = 'GOLD_LOAN';

const uuid = (what: string) => z.uuid(`Choose ${what}`);
const checklistItemInput = z
  .object({
    itemCode: z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/, 'Unknown checklist item'),
    status: z.enum(CHECKLIST_STATUSES, 'Mark each document as with us or with the customer'),
    note: z.string().trim().max(200, 'Keep the note under 200 characters').nullish(),
  })
  .strict();
const choiceInput = z.object({
  schemeId: uuid('a scheme'),
  schemeVersion: z.number().int().min(1),
  schemeChoiceReason: z.string().trim().max(500, 'Keep the reason under 500 characters').nullish(),
  amountPaise: positivePaiseString,
  checklist: z.array(checklistItemInput).max(60),
});
const submitInput = choiceInput.extend({ appraisalId: uuid('an appraisal') }).strict();
const resubmitInput = choiceInput.extend({ requestId: uuid('a request'), expectedVersion: z.number().int().min(1) }).strict();
const cancelInput = z.object({
  requestId: uuid('a request'),
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().min(3, 'Say why the request is cancelled').max(500, 'Keep the reason under 500 characters'),
}).strict();

export interface GoldLoanChecklistTemplate {
  label: string;
  items: { code: string; label: string; documentType: DocumentType | null; required: boolean }[];
}

/** The GOLD_LOAN checklist from settings `documents.checklists`; null until an MD sets one up (the PDF does not list it). */
export async function goldLoanChecklist(db: DbOrTx): Promise<GoldLoanChecklistTemplate | null> {
  const all = await getSetting(db, 'documents.checklists');
  const c = all.find((x) => x.requestType === GOLD_LOAN_CHECKLIST_TYPE);
  return c ? { label: c.label, items: c.items.map((i) => ({ code: i.code, label: i.label, documentType: i.documentType, required: i.required })) } : null;
}

interface AppraisalForChoice {
  id: string;
  customerId: string;
  branchId: string;
  status: AppraisalStatus;
  eligibility: unknown;
}

/**
 * Checks a scheme / amount / checklist choice against a completed appraisal's frozen eligibility and builds the
 * GOLD_LOAN requests.data. Field errors are keyed by the input names (schemeId, schemeChoiceReason, amountPaise,
 * checklist.<code>).
 */
async function buildRequestData(db: DbOrTx, a: AppraisalForChoice, input: z.infer<typeof choiceInput>): Promise<GoldLoanRequestData> {
  const parsed = appraisalEligibilitySchema.safeParse(a.eligibility);
  if (!parsed.success) throw new ValidationError('This appraisal has no scheme list. Ask the appraiser to complete it again.');
  const eligibility = parsed.data;
  const offer = eligibility.schemes.find((s) => s.schemeId === input.schemeId && s.schemeVersion === input.schemeVersion);
  if (!offer) {
    throw new ValidationError('This scheme was not offered for this appraisal. Choose one from the list.', { schemeId: 'Choose a scheme from the list' });
  }
  if (!offer.eligible) {
    throw new ValidationError('This gold is not eligible under the chosen scheme. Choose an eligible scheme.', { schemeId: 'Choose an eligible scheme' });
  }
  const [scheme] = await db
    .select({ concernId: schemes.concernId, active: schemes.active, loanType: schemes.loanType, config: schemeVersions.config })
    .from(schemeVersions)
    .innerJoin(schemes, eq(schemes.id, schemeVersions.schemeId))
    .where(and(eq(schemeVersions.schemeId, input.schemeId), eq(schemeVersions.version, input.schemeVersion)));
  if (!scheme || scheme.loanType !== 'GOLD') throw new ValidationError('This scheme was not found. Choose another scheme.', { schemeId: 'Choose a scheme from the list' });
  if (!scheme.active) throw new ValidationError('This scheme has been switched off since the appraisal. Choose another scheme.', { schemeId: 'Choose an active scheme' });
  const stored = parseStoredSchemeConfig(scheme.config);
  if (!isBookableSchemeConfig(stored)) {
    throw new ValidationError('This scheme version still needs an MD to choose some of its rules. Choose another scheme.', { schemeId: 'Choose another scheme' });
  }

  const best = eligibility.bestFit;
  const isBest = best !== null && best.schemeId === input.schemeId && best.schemeVersion === input.schemeVersion;
  const reason = input.schemeChoiceReason?.trim() || null;
  if (best !== null && !isBest && (reason === null || reason.length < 3)) {
    throw new ValidationError('Say why you chose a scheme other than the recommended one.', { schemeChoiceReason: 'Say why you chose this scheme' });
  }

  const amount = BigInt(input.amountPaise);
  const eligible = BigInt(offer.eligiblePaise);
  if (amount > eligible) {
    throw new ValidationError('The amount is more than this gold is eligible for under the chosen scheme.', {
      amountPaise: 'Enter an amount up to the eligible amount',
    });
  }
  const { minAmountPaise, maxAmountPaise } = stored.config;
  if (minAmountPaise !== null && amount < BigInt(minAmountPaise)) {
    throw new ValidationError('The amount is below the scheme’s minimum loan.', { amountPaise: 'Enter at least the scheme’s minimum' });
  }
  if (maxAmountPaise !== null && amount > BigInt(maxAmountPaise)) {
    throw new ValidationError('The amount is above the scheme’s maximum loan.', { amountPaise: 'Enter at most the scheme’s maximum' });
  }

  const checklist = await checkChecklist(db, a.customerId, input.checklist);
  return goldLoanRequestDataSchema.parse({
    appraisalId: a.id,
    concernId: scheme.concernId,
    schemeId: input.schemeId,
    schemeVersion: input.schemeVersion,
    schemeChoiceReason: isBest ? null : reason,
    amountPaise: amount.toString(),
    eligiblePaise: eligible.toString(),
    checklist,
  });
}

/**
 * The checklist as stored: every template item once, in template order (items not sent count as NOT_MARKED). A
 * required item is satisfied when it is WITH_US or the customer already has a current document of its type (as on the
 * Stage 2 checklist). Without a GOLD_LOAN template the checklist is empty.
 */
async function checkChecklist(db: DbOrTx, customerId: string, items: z.infer<typeof checklistItemInput>[]): Promise<GoldLoanRequestData['checklist']> {
  const template = await goldLoanChecklist(db);
  const byCode = new Map<string, z.infer<typeof checklistItemInput>>();
  for (const i of items) {
    if (byCode.has(i.itemCode)) throw new ValidationError('A checklist item was sent twice. Reload the page and try again.');
    byCode.set(i.itemCode, i);
  }
  if (!template) {
    if (items.length > 0) throw new ValidationError('There is no gold-loan checklist set up any more. Reload the page and try again.');
    return [];
  }
  const known = new Set(template.items.map((i) => i.code));
  if ([...byCode.keys()].some((c) => !known.has(c))) {
    throw new ValidationError('The checklist has changed. Reload the page and try again.');
  }
  const neededTypes = template.items.filter((i) => i.required && i.documentType).map((i) => i.documentType!);
  const onFile = new Set<string>(
    neededTypes.length === 0
      ? []
      : (await db.select({ type: documents.type }).from(documents)
        .where(and(eq(documents.customerId, customerId), isNull(documents.supersededAt), inArray(documents.type, neededTypes))))
        .map((d) => d.type),
  );
  const fieldErrors: Record<string, string> = {};
  const out = template.items.map((t) => {
    const sent = byCode.get(t.code);
    const status: ChecklistStatus = sent?.status ?? 'NOT_MARKED';
    if (t.required && status !== 'WITH_US' && !(t.documentType && onFile.has(t.documentType))) {
      fieldErrors[`checklist.${t.code}`] = `${t.label} is needed: keep it with us before you submit`;
    }
    return { itemCode: t.code, status, note: sent?.note?.trim() || null };
  });
  if (Object.keys(fieldErrors).length > 0) throw new ValidationError('Some required documents are not with us yet.', fieldErrors);
  return out;
}

const STATUS_MESSAGE: Record<Exclude<AppraisalStatus, 'COMPLETED'>, string> = {
  DRAFT: 'This appraisal is not finished yet. Wait for the appraiser to complete it.',
  USED: 'This appraisal is already used by another request.',
  CANCELLED: 'This appraisal was cancelled. Ask for a new appraisal.',
};

/**
 * requests.raise: SubmitGoldLoanInput → checks the appraisal is COMPLETED and not used, the scheme version is in its
 * eligibility snapshot and eligible, a reason when not the best fit, amount ≤ eligible (and within the scheme's
 * min/max), the GOLD_LOAN checklist's required items; then, in one transaction, marks the appraisal USED and calls
 * raiseRequest({ type: 'GOLD_LOAN', amountPaise, appraisalId, data: goldLoanRequestDataSchema }).
 */
export async function submitGoldLoanRequest(db: Db, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string }> {
  assertCan(actor, 'requests.raise');
  const v = parseInput(submitInput, input);
  const scope = branchScope(actor, 'requests.raise');
  return db.transaction(async (tx) => {
    const [a] = await tx
      .select({ id: appraisals.id, customerId: appraisals.customerId, branchId: appraisals.branchId, status: appraisals.status, eligibility: appraisals.eligibility })
      .from(appraisals)
      .where(and(eq(appraisals.id, v.appraisalId), scope ? eq(appraisals.branchId, scope) : undefined))
      .for('update');
    if (!a) throw new NotFoundError('This appraisal was not found.');
    assertCan(actor, 'requests.raise', { branchId: a.branchId });
    if (a.status !== 'COMPLETED') throw new ValidationError(STATUS_MESSAGE[a.status]);
    const data = await buildRequestData(tx, a, v);
    await tx.update(appraisals).set({ status: 'USED', version: sql`${appraisals.version} + 1` }).where(eq(appraisals.id, a.id));
    const r = await raiseRequest(tx, actor, {
      type: 'GOLD_LOAN', customerId: a.customerId, amountPaise: data.amountPaise, appraisalId: a.id, loanId: null, data,
    });
    return { requestId: r.requestId, ref: r.ref };
  });
}

/**
 * requests.raise: a RETURNED gold-loan request goes back for approval with a new scheme / amount / checklist choice on
 * the same appraisal (checked exactly as on submit), through the workflow's resubmitRequest. To use a different
 * appraisal, cancel the request (cancelGoldLoanRequest frees the appraisal) and start again.
 */
export async function resubmitGoldLoanRequest(db: Db, actor: Actor, input: unknown): Promise<{ requestId: string }> {
  assertCan(actor, 'requests.raise');
  const v = parseInput(resubmitInput, input);
  const scope = branchScope(actor, 'requests.raise');
  const [r] = await db
    .select({ id: requests.id, type: requests.type, status: requests.status, appraisalId: requests.appraisalId, branchId: requests.branchId })
    .from(requests)
    .where(and(eq(requests.id, v.requestId), scope ? eq(requests.branchId, scope) : undefined));
  if (!r || r.type !== 'GOLD_LOAN' || !r.appraisalId) throw new NotFoundError('This request was not found.');
  assertCan(actor, 'requests.raise', { branchId: r.branchId });
  if (r.status !== 'RETURNED') throw new ValidationError('Only a request that was sent back can be sent again.');
  const [a] = await db
    .select({ id: appraisals.id, customerId: appraisals.customerId, branchId: appraisals.branchId, status: appraisals.status, eligibility: appraisals.eligibility })
    .from(appraisals).where(eq(appraisals.id, r.appraisalId));
  // USED by this request, or freed back to COMPLETED while it was returned (the workflow marks it USED again).
  if (!a || (a.status !== 'USED' && a.status !== 'COMPLETED')) {
    throw new ValidationError('This request’s appraisal can no longer be used. Cancel the request and start again.');
  }
  const data = await buildRequestData(db, a, v);
  await resubmitRequest(db, actor, { requestId: r.id, expectedVersion: v.expectedVersion, data, amountPaise: data.amountPaise });
  return { requestId: r.id };
}

/**
 * requests.raise: the raiser cancels a gold-loan request (workflow cancelRequest, reason required); its appraisal then
 * goes back to COMPLETED so the customer's gold need not be appraised again.
 */
export async function cancelGoldLoanRequest(db: Db, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'requests.raise');
  const v = parseInput(cancelInput, input);
  const scope = branchScope(actor, 'requests.raise');
  const [r] = await db
    .select({ id: requests.id, type: requests.type, appraisalId: requests.appraisalId })
    .from(requests)
    .where(and(eq(requests.id, v.requestId), scope ? eq(requests.branchId, scope) : undefined));
  if (!r || r.type !== 'GOLD_LOAN') throw new NotFoundError('This request was not found.');
  await cancelRequest(db, actor, { requestId: r.id, expectedVersion: v.expectedVersion, reason: v.reason });
  if (!r.appraisalId) return;
  const [a] = await db.select({ status: appraisals.status, version: appraisals.version }).from(appraisals).where(eq(appraisals.id, r.appraisalId));
  if (a?.status === 'USED') await freeAppraisal(db, actor, { appraisalId: r.appraisalId, expectedVersion: a.version, to: 'COMPLETED' });
}

// ---------- Reads for the journey screens (requests.raise, branch-scoped) ----------

export interface JourneyCustomer {
  id: string;
  cid: string;
  fullName: string;
  branchId: string;
  branchName: string;
}

/** "CID0187", "cid 187" or "187" → "CID0187"; null when it is not a CID. */
export function normaliseCidInput(text: string): string | null {
  const s = text.replace(/\s+/g, '').toUpperCase();
  const digits = s.startsWith('CID') ? s.slice(3) : s;
  if (!/^\d{1,12}$/.test(digits)) return null;
  const n = Number(digits);
  return Number.isSafeInteger(n) && n >= 1 ? `CID${String(n).padStart(4, '0')}` : null;
}

/** The customer for the journey, by uuid or CID, within the actor's branch scope (NotFound outside it). */
export async function findJourneyCustomer(db: DbOrTx, actor: Actor, idOrCid: string): Promise<JourneyCustomer> {
  assertCan(actor, 'requests.raise');
  const scope = branchScope(actor, 'requests.raise');
  const key = idOrCid.trim();
  const cid = isUuid(key) ? null : normaliseCidInput(key);
  if (!isUuid(key) && !cid) throw new ValidationError('Enter the customer’s CID, like CID0187.', { cid: 'Enter a CID like CID0187' });
  const [c] = await db
    .select({ id: customers.id, cid: customers.cid, fullName: customers.fullName, branchId: customers.branchId, branchName: branches.name })
    .from(customers)
    .innerJoin(branches, eq(branches.id, customers.branchId))
    .where(and(cid ? eq(customers.cid, cid) : eq(customers.id, key), scope ? eq(customers.branchId, scope) : undefined));
  if (!c) throw new NotFoundError('No customer with this CID in your branch. Check the number, or register the customer first.');
  return c;
}

export interface JourneyAppraisalRow {
  id: string;
  status: AppraisalStatus;
  /** Requested from the appraisers and not taken yet. */
  waiting: boolean;
  appraiserName: string | null;
  requestedByName: string | null;
  createdAt: Date;
  completedAt: Date | null;
  rateDate: string | null;
  totalNetMg: number | null;
  metalValuePaise: bigint | null;
  jewelCount: number;
  version: number;
}

/** The customer's appraisals the journey can use or wait for (DRAFT and COMPLETED), newest first. */
export async function listJourneyAppraisals(db: DbOrTx, actor: Actor, customerId: string): Promise<JourneyAppraisalRow[]> {
  const c = await findJourneyCustomer(db, actor, customerId);
  const appraiser = alias(staff, 'appraiser');
  const requester = alias(staff, 'requester');
  const jewelCounts = db.select({ appraisalId: jewels.appraisalId, n: count().as('n') }).from(jewels).groupBy(jewels.appraisalId).as('jc');
  const rows = await db
    .select({
      id: appraisals.id, status: appraisals.status, appraiserId: appraisals.appraiserStaffId, appraiserName: appraiser.name,
      requestedByName: requester.name, createdAt: appraisals.createdAt, completedAt: appraisals.completedAt, rateDate: appraisals.rateDate,
      totalNetMg: appraisals.totalNetMg, metalValuePaise: appraisals.metalValuePaise, jewelCount: jewelCounts.n, version: appraisals.version,
    })
    .from(appraisals)
    .leftJoin(appraiser, eq(appraiser.id, appraisals.appraiserStaffId))
    .leftJoin(requester, eq(requester.id, appraisals.requestedBy))
    .leftJoin(jewelCounts, eq(jewelCounts.appraisalId, appraisals.id))
    .where(and(eq(appraisals.customerId, c.id), inArray(appraisals.status, ['DRAFT', 'COMPLETED'])))
    .orderBy(desc(appraisals.createdAt), desc(appraisals.id))
    .limit(20);
  return rows.map(({ appraiserId, jewelCount, ...r }) => ({ ...r, waiting: r.status === 'DRAFT' && appraiserId === null, jewelCount: Number(jewelCount ?? 0) }));
}

export interface JourneyAppraisal {
  id: string;
  customerId: string;
  status: AppraisalStatus;
  appraiserName: string | null;
  completedAt: Date | null;
  valuation: AppraisalValuationSnapshot | null;
  eligibility: AppraisalEligibilitySnapshot | null;
  jewelCount: number;
  version: number;
}

/** One appraisal with its frozen valuation and per-scheme eligibility, for the scheme and amount steps. */
export async function getJourneyAppraisal(db: DbOrTx, actor: Actor, appraisalId: string): Promise<JourneyAppraisal> {
  assertCan(actor, 'requests.raise');
  if (!isUuid(appraisalId)) throw new NotFoundError('This appraisal was not found.');
  const scope = branchScope(actor, 'requests.raise');
  const [a] = await db
    .select({
      id: appraisals.id, customerId: appraisals.customerId, status: appraisals.status, appraiserName: staff.name, completedAt: appraisals.completedAt,
      valuation: appraisals.valuation, eligibility: appraisals.eligibility, version: appraisals.version,
    })
    .from(appraisals)
    .leftJoin(staff, eq(staff.id, appraisals.appraiserStaffId))
    .where(and(eq(appraisals.id, appraisalId), scope ? eq(appraisals.branchId, scope) : undefined));
  if (!a) throw new NotFoundError('This appraisal was not found.');
  const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(jewels).where(eq(jewels.appraisalId, a.id));
  const valuation = appraisalValuationSchema.safeParse(a.valuation);
  const eligibility = appraisalEligibilitySchema.safeParse(a.eligibility);
  return {
    id: a.id, customerId: a.customerId, status: a.status, appraiserName: a.appraiserName, completedAt: a.completedAt,
    valuation: valuation.success ? valuation.data : null,
    eligibility: eligibility.success ? eligibility.data : null,
    jewelCount: Number(n),
    version: a.version,
  };
}

export interface JourneySchemeTerms {
  schemeId: string;
  schemeVersion: number;
  active: boolean;
  minAmountPaise: bigint | null;
  maxAmountPaise: bigint | null;
  tenure: { unit: 'DAYS' | 'MONTHS'; count: number } | null;
}

/** The current state and amount limits of the scheme versions an appraisal offered (hints for the amount step). */
export async function journeySchemeTerms(db: DbOrTx, offers: readonly { schemeId: string; schemeVersion: number }[]): Promise<JourneySchemeTerms[]> {
  if (offers.length === 0) return [];
  const rows = await db
    .select({ schemeId: schemeVersions.schemeId, version: schemeVersions.version, config: schemeVersions.config, active: schemes.active })
    .from(schemeVersions)
    .innerJoin(schemes, eq(schemes.id, schemeVersions.schemeId))
    .where(inArray(schemeVersions.schemeId, [...new Set(offers.map((o) => o.schemeId))]));
  return offers.flatMap((o) => {
    const r = rows.find((x) => x.schemeId === o.schemeId && x.version === o.schemeVersion);
    if (!r) return [];
    let config: ReturnType<typeof parseStoredSchemeConfig>['config'] | null = null;
    try { config = parseStoredSchemeConfig(r.config).config; } catch { /* unreadable: no hints */ }
    return [{
      schemeId: o.schemeId, schemeVersion: o.schemeVersion, active: r.active,
      minAmountPaise: config?.minAmountPaise ? BigInt(config.minAmountPaise) : null,
      maxAmountPaise: config?.maxAmountPaise ? BigInt(config.maxAmountPaise) : null,
      tenure: config?.tenure ?? null,
    }];
  });
}

/** Types of the customer's current documents (a required checklist item with such a document counts as on file). */
export async function journeyDocumentsOnFile(db: DbOrTx, actor: Actor, customerId: string): Promise<DocumentType[]> {
  const c = await findJourneyCustomer(db, actor, customerId);
  const rows = await db.selectDistinct({ type: documents.type }).from(documents)
    .where(and(eq(documents.customerId, c.id), isNull(documents.supersededAt)));
  return rows.map((r) => r.type);
}
