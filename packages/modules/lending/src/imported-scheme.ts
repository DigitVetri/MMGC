// Owner: 3b track A. Assign a scheme to imported loans (3a money M-1): ONE MD assigns it and it applies at once (product
// owner 3 Dec: one MD changes money settings alone; every MD is told in My actions); answer 5.1 — the sheet's pending
// interest includes the import day. IMPORTED_SCHEME_ASSIGN requests raised before 3 Dec are still applied by applyImportedScheme.
// Replace the bodies, keep the signatures (s3b-contracts-report.md appendix). Services (db, actor, input: unknown) validate
// with parseInput; functions that compose into one business transaction take Tx. I6: callers run them inside
// gatedAction's transaction; S3 / PDFs only through the document_jobs outbox.
//
// Product owner, 2 Dec 2026: every old loan is imported; until an MD assigns its scheme, nothing is processed on it
// (servicing-state assertServiceable refuses with a plain message); an easy "Assign scheme" from the loan and a list of
// loans waiting for a scheme, with a link to create the scheme when it does not exist yet. Each loan shows a suggestion,
// never applied by itself: the page passes an AI suggester when the AI is configured (`aiSchemeSuggester`); without
// one, or when the AI fails or is slow, the suggestion is the one ready scheme of the loan's company whose monthly rate
// equals the Excel rate (`rateMatchSuggestion`). Final review P-I5: the suggester is an argument (never a process-wide
// global, so each MD's AI calls are logged under that MD), the listing waits at most SUGGEST_BUDGET_MS for it, and AI
// answers are kept for the day per company + Excel rate + scheme set.
import { z } from 'zod';
import {
  and, asc, concerns, customerEvents, customers, eq, inArray, isNull, loanEvents, loans, requests, schemeVersions, schemes, type DbOrTx,
} from '@mmgc/db';
import {
  OPENING_ANCHORS, SchemeConfigError, assertBookableSchemeConfig, importedSchemeAssignRequestDataSchema, parseStoredSchemeConfig, todayIST,
} from '@mmgc/domain';
import {
  ConflictError, ForbiddenError, NotFoundError, ValidationError, assertCan, branchScope, can, createActionItem, parseInput, recordAudit, toAuditJson, type Actor,
} from '@mmgc/platform';
import { WITHDRAWN_APPROVAL_MESSAGE, closeToCompleteItem } from '@mmgc/workflow';

export interface ImportedLoanRow {
  loanId: string;
  subHead: string;
  customerCid: string;
  customerName: string;
  asOf: string;
  principalPaise: bigint;
  interestPaise: bigint;
  /** An open IMPORTED_SCHEME_ASSIGN request, if any. */
  pendingRequestId: string | null;
  /** Track A additions. */
  concernId: string;
  concernCode: string;
  /** The sheet's rate (bps per month), as imported — a hint for choosing the scheme, never applied by itself. */
  sheetRateBpsPerMonth: number | null;
  loanDate: string | null;
  /** The pending request's reference and status (PENDING / RETURNED), or a COMPLETED one waiting to be applied. */
  request: { id: string; ref: string; status: string; schemeId: string; schemeVersion: number; openingAnchor: string } | null;
  /** Stage 10 hook: an AI suggestion of the scheme (null until a suggester is registered). Never applied without an MD. */
  suggestion: SchemeSuggestion | null;
}

/** What a scheme suggester (Stage 10, AI) proposes for one imported loan — shown to the MD as a hint, never applied. */
export interface SchemeSuggestion {
  schemeId: string;
  schemeVersion: number;
  /** Plain-English reason shown to the MD. */
  why: string;
}

/** A scheme suggester (the AI one: aiSchemeSuggester). Passed to listImportedLoansWithoutScheme; default: the rate match. */
export type SchemeSuggester = (loan: { loanId: string; concernId: string; sheetRateBpsPerMonth: number | null; principalPaise: bigint }) => Promise<SchemeSuggestion | null>;

/** The longest the imported-loans list waits for suggestions in all; a slower one shows the rate match (P-I5). */
export const SUGGEST_BUDGET_MS = 8_000;
const TIMED_OUT = Symbol('timed out');
const beforeDeadline = <T>(p: Promise<T>, deadline: number): Promise<T | typeof TIMED_OUT> => {
  const left = deadline - Date.now();
  if (left <= 0) return Promise.resolve(TIMED_OUT);
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<typeof TIMED_OUT>((r) => { timer = setTimeout(() => r(TIMED_OUT), left); })])
    .finally(() => clearTimeout(timer));
};

export const IMPORTED_MESSAGES = {
  notImported: 'Only an imported loan is given a scheme this way.',
  already: 'This imported loan already has its scheme.',
  wrongScheme: 'Choose a gold scheme of this loan’s concern.',
  anchor: 'Choose where interest after the import counts its months from',
} as const;

/**
 * importedLoans.assignScheme: imported OPEN loans without a scheme yet. `opts.suggester` (the AI) proposes each loan's
 * scheme; the list waits for it at most `opts.budgetMs` (SUGGEST_BUDGET_MS) in all, then shows the rate match.
 */
export async function listImportedLoansWithoutScheme(
  db: DbOrTx, actor: Actor, opts: { suggester?: SchemeSuggester | null; budgetMs?: number } = {},
): Promise<ImportedLoanRow[]> {
  const suggester = opts.suggester ?? null;
  assertCan(actor, 'importedLoans.assignScheme');
  const scope = branchScope(actor, 'importedLoans.assignScheme');
  const rows = await db.select({
    loanId: loans.id, subHead: loans.subHead, customerCid: customers.cid, customerName: customers.fullName, concernId: loans.concernId,
    concernCode: concerns.code, sheetRateBpsPerMonth: loans.roiBpsPerMonth, loanDate: loans.loanDate, asOf: loanEvents.eventDate,
    principalPaise: loanEvents.principalPaise, interestPaise: loanEvents.interestPaise,
  }).from(loans)
    .innerJoin(customers, eq(customers.id, loans.customerId)).innerJoin(concerns, eq(concerns.id, loans.concernId))
    .innerJoin(loanEvents, and(eq(loanEvents.loanId, loans.id), eq(loanEvents.kind, 'OPENING_BALANCE')))
    .where(and(eq(loans.source, 'IMPORT'), eq(loans.status, 'OPEN'), isNull(loans.schemeId), scope ? eq(customers.branchId, scope) : undefined))
    .orderBy(asc(concerns.code), asc(loans.subHead)).limit(1000);
  const ids = rows.map((r) => r.loanId);
  const reqs = ids.length === 0 ? [] : await db.select({ id: requests.id, ref: requests.ref, status: requests.status, loanId: requests.loanId, data: requests.data })
    .from(requests)
    .where(and(eq(requests.type, 'IMPORTED_SCHEME_ASSIGN'), inArray(requests.loanId, ids), inArray(requests.status, ['PENDING', 'RETURNED', 'COMPLETED']), isNull(requests.withdrawnAt)));
  const schemesOf = new Map<string, Awaited<ReturnType<typeof assignableSchemes>>>();
  for (const r of rows) if (!schemesOf.has(r.concernId)) schemesOf.set(r.concernId, await assignableSchemes(db, actor, r.concernId));
  // The suggester's answers, all at once (it keeps one call per company + Excel rate), within one overall time budget.
  const deadline = Date.now() + (opts.budgetMs ?? SUGGEST_BUDGET_MS);
  const suggested = suggester
    ? await Promise.all(rows.map((r) => beforeDeadline(
      suggester({ loanId: r.loanId, concernId: r.concernId, sheetRateBpsPerMonth: r.sheetRateBpsPerMonth, principalPaise: r.principalPaise })
        .catch(() => null),
      deadline,
    )))
    : rows.map((): typeof TIMED_OUT => TIMED_OUT);
  return rows.map((r, i) => {
    const req = reqs.find((q) => q.loanId === r.loanId);
    const d = req ? importedSchemeAssignRequestDataSchema.safeParse(req.data) : null;
    const ai = suggested[i];
    return {
      ...r,
      pendingRequestId: req && req.status !== 'COMPLETED' ? req.id : null,
      request: req && d?.success
        ? { id: req.id, ref: req.ref, status: req.status, schemeId: d.data.schemeId, schemeVersion: d.data.schemeVersion, openingAnchor: d.data.openingAnchor }
        : null,
      suggestion: ai !== TIMED_OUT && ai !== undefined ? ai : rateMatchSuggestion(r.sheetRateBpsPerMonth, schemesOf.get(r.concernId) ?? []),
    };
  });
}

/** The gold schemes an imported loan of `concernId` may be given: each scheme's latest version, bookable or not (shown why). */
export async function assignableSchemes(db: DbOrTx, actor: Actor, concernId: string) {
  assertCan(actor, 'importedLoans.assignScheme');
  return goldSchemesOf(db, concernId);
}

/**
 * P-I5: AI answers kept for the day per company + Excel rate + ready scheme set (code@version), across page renders, so a
 * re-render after an assignment does not ask the AI again. Only answers (not failures) are kept; bounded in size.
 */
const AI_DAY_CACHE = new Map<string, SchemeSuggestion | null>();
const AI_DAY_CACHE_MAX = 2_000;
/** Test support: forget the day's AI answers. */
export function clearSchemeSuggestionCache(): void {
  AI_DAY_CACHE.clear();
}

/** At most this many AI calls at once from one listing (the rest wait their turn). */
const AI_CONCURRENCY = 3;

/**
 * H (controller 3 Dec, A's NEEDS_CONTEXT 1): the AI scheme suggester — `suggest` is the AI layer's suggestScheme (the
 * web passes it, bound to the MD viewing the page; lending does not depend on @mmgc/ai). Only the Excel rate, the
 * principal and the company's active, ready schemes are sent (no name, no CID). Same concern + Excel rate → one call
 * (memo for this suggester, and the day cache). A code not offered, an AI failure or no fit → the rate-match hint. A
 * suggestion only: never applied, never pre-selected.
 */
export function aiSchemeSuggester(
  db: DbOrTx,
  suggest: (input: { sheetRateBpsPerMonth: number | null; principalPaise: string; schemes: { code: string; name: string; monthlyRateBps: number | null }[] }, loanId: string)
    => Promise<{ schemeCode: string | null; reason: string; confidence: number }>,
): SchemeSuggester {
  const memo = new Map<string, Promise<SchemeSuggestion | null>>();
  let running = 0;
  const waiting: (() => void)[] = [];
  const slot = async () => {
    if (running >= AI_CONCURRENCY) await new Promise<void>((r) => waiting.push(r));
    running += 1;
  };
  const release = () => {
    running -= 1;
    waiting.shift()?.();
  };
  return (loan) => {
    const key = `${loan.concernId}:${loan.sheetRateBpsPerMonth ?? 'none'}`;
    if (!memo.has(key)) {
      memo.set(key, (async () => {
        const ready = (await goldSchemesOf(db, loan.concernId)).filter((x) => x.active && x.bookable);
        if (ready.length === 0) return null;
        const dayKey = `${todayIST()}|${key}|${ready.map((x) => `${x.code}@${x.schemeVersion}`).join(',')}`;
        if (AI_DAY_CACHE.has(dayKey)) return AI_DAY_CACHE.get(dayKey)!;
        await slot();
        try {
          const r = await suggest({
            sheetRateBpsPerMonth: loan.sheetRateBpsPerMonth, principalPaise: loan.principalPaise.toString(),
            schemes: ready.map((x) => ({ code: x.code, name: x.name, monthlyRateBps: x.monthlyRateBps })),
          }, loan.loanId);
          const hit = ready.find((x) => x.code === r.schemeCode);
          const answer = hit
            ? { schemeId: hit.schemeId, schemeVersion: hit.schemeVersion, why: `AI suggestion: ${hit.code} (${hit.name}, version ${hit.schemeVersion}) — ${r.reason}` }
            : rateMatchSuggestion(loan.sheetRateBpsPerMonth, ready);
          if (AI_DAY_CACHE.size >= AI_DAY_CACHE_MAX) AI_DAY_CACHE.clear();
          AI_DAY_CACHE.set(dayKey, answer);
          return answer;
        } catch {
          // The AI is a hint: on any failure the rate match is shown (the call is logged by the AI layer); not kept.
          return rateMatchSuggestion(loan.sheetRateBpsPerMonth, ready);
        } finally {
          release();
        }
      })());
    }
    return memo.get(key)!;
  };
}

async function goldSchemesOf(db: DbOrTx, concernId: string) {
  const rows = await db.select({ schemeId: schemes.id, code: schemes.code, name: schemes.name, active: schemes.active, version: schemeVersions.version, config: schemeVersions.config })
    .from(schemes).innerJoin(schemeVersions, eq(schemeVersions.schemeId, schemes.id))
    .where(and(eq(schemes.concernId, concernId), eq(schemes.loanType, 'GOLD'))).orderBy(asc(schemes.code), asc(schemeVersions.version));
  const latest = new Map<string, (typeof rows)[number]>();
  for (const r of rows) latest.set(r.schemeId, r);
  return [...latest.values()].map((r) => {
    let bookable = false;
    let why: string | null = null;
    try {
      assertBookableSchemeConfig(parseStoredSchemeConfig(r.config));
      bookable = true;
    } catch (e) {
      if (!(e instanceof SchemeConfigError)) throw e;
      why = e.message;
    }
    // The monthly rate, for the suggestion (null for a per-year scheme or an unreadable version).
    let monthlyRateBps: number | null = null;
    try {
      const c = parseStoredSchemeConfig(r.config).config;
      monthlyRateBps = c.interestBasis === 'MONTHLY_RATE' ? c.rateBps : null;
    } catch (e) {
      if (!(e instanceof SchemeConfigError)) throw e;
    }
    return { schemeId: r.schemeId, schemeVersion: r.version, code: r.code, name: r.name, active: r.active, bookable, why, monthlyRateBps };
  });
}

/**
 * The rate-match suggestion, shown when no AI is configured and as the AI's fallback (failure, no fit, too slow): the
 * one active, ready (bookable) scheme whose monthly rate equals the Excel rate. None when the Excel has no rate, or when
 * no scheme or more than one matches (the MD chooses). A hint only — the MD still picks the scheme and the anchor.
 */
export function rateMatchSuggestion(
  sheetRateBpsPerMonth: number | null,
  schemes: readonly { schemeId: string; schemeVersion: number; code: string; name: string; active: boolean; bookable: boolean; monthlyRateBps: number | null }[],
): SchemeSuggestion | null {
  if (sheetRateBpsPerMonth === null) return null;
  const same = schemes.filter((s) => s.active && s.bookable && s.monthlyRateBps === sheetRateBpsPerMonth);
  if (same.length !== 1) return null;
  const s = same[0]!;
  return {
    schemeId: s.schemeId, schemeVersion: s.schemeVersion,
    why: `${s.code} (${s.name}, version ${s.schemeVersion}) is the only ready scheme of this company with the Excel file’s monthly rate.`,
  };
}

const assignSchema = z.object({
  loanId: z.uuid(),
  schemeId: z.uuid('Choose a scheme'),
  schemeVersion: z.coerce.number().int().min(1, 'Choose a scheme'),
  // Both have no default (M-1): the MD chooses each.
  openingAnchor: z.enum(OPENING_ANCHORS, IMPORTED_MESSAGES.anchor),
  reason: z.string().trim().min(3, 'Say why this scheme (at least 3 characters)').max(500),
}).strict();

async function assertAssignable(db: DbOrTx, l: { source: string; schemeId: string | null; status: string; concernId: string }, schemeId: string, version: number) {
  if (l.source !== 'IMPORT') throw new ValidationError(IMPORTED_MESSAGES.notImported);
  if (l.schemeId !== null) throw new ConflictError(IMPORTED_MESSAGES.already);
  if (l.status === 'CLOSED') throw new ConflictError('This loan is closed.');
  const [sv] = await db.select({ config: schemeVersions.config, concernId: schemes.concernId, loanType: schemes.loanType })
    .from(schemeVersions).innerJoin(schemes, eq(schemes.id, schemeVersions.schemeId))
    .where(and(eq(schemeVersions.schemeId, schemeId), eq(schemeVersions.version, version)));
  if (!sv || sv.concernId !== l.concernId || sv.loanType !== 'GOLD') throw new ValidationError(IMPORTED_MESSAGES.wrongScheme, { schemeId: IMPORTED_MESSAGES.wrongScheme });
  try {
    // AM-15: a version missing a rule (the I-2 part-month rule) or with assumed rules is refused (the DB refuses it too, 0027).
    assertBookableSchemeConfig(parseStoredSchemeConfig(sv.config));
  } catch (e) {
    if (e instanceof SchemeConfigError) throw new ValidationError(e.message, { schemeId: e.message });
    throw e;
  }
}

/**
 * importedLoans.assignScheme (MD): assigns the scheme version and the opening anchor (no default) to an imported loan —
 * applied at once by the one MD (product owner 3 Dec: no second-MD confirmation): loans.scheme_id/version/opening_anchor,
 * event IMPORTED_SCHEME_ASSIGNED, audit with the reason, and a My-actions note for every MD (payments.importedSchemeAssigned).
 * Lock order: the loan row (FOR UPDATE) → audit last. Refused while an old (pre-3 Dec) request for the loan is open.
 */
export async function assignImportedScheme(db: DbOrTx, actor: Actor, input: unknown): Promise<{ loanId: string }> {
  assertCan(actor, 'importedLoans.assignScheme');
  const v = parseInput(assignSchema, input);
  return db.transaction(async (tx) => {
    const [l] = await tx.select({
      id: loans.id, subHead: loans.subHead, source: loans.source, schemeId: loans.schemeId, status: loans.status, concernId: loans.concernId,
      customerId: loans.customerId, branchId: customers.branchId,
    }).from(loans).innerJoin(customers, eq(customers.id, loans.customerId)).where(eq(loans.id, v.loanId)).for('update', { of: loans });
    if (!l || !can(actor, 'importedLoans.assignScheme', { branchId: l.branchId })) throw new NotFoundError('This loan was not found.');
    await assertAssignable(tx, l, v.schemeId, v.schemeVersion);
    const [open] = await tx.select({ ref: requests.ref }).from(requests)
      .where(and(eq(requests.loanId, l.id), eq(requests.type, 'IMPORTED_SCHEME_ASSIGN'), inArray(requests.status, ['PENDING', 'RETURNED'])));
    if (open) throw new ConflictError(`Request ${open.ref} for this loan's scheme is still open. Finish or cancel it first.`);
    const [sch] = await tx.select({ code: schemes.code, name: schemes.name }).from(schemes).where(eq(schemes.id, v.schemeId));
    await tx.update(loans).set({ schemeId: v.schemeId, schemeVersion: v.schemeVersion, openingAnchor: v.openingAnchor }).where(eq(loans.id, l.id));
    await tx.insert(customerEvents).values({
      customerId: l.customerId, kind: 'IMPORTED_SCHEME_ASSIGNED', actorStaffId: actor.staffId, entityType: 'loan', entityId: l.id,
      summary: toAuditJson({ subHead: l.subHead, ref: null, schemeVersion: v.schemeVersion, openingAnchor: v.openingAnchor }) as Record<string, unknown>,
    });
    // Every MD sees the change in My actions (product owner 3 Dec); a note to read, closed by hand.
    await createActionItem(tx, {
      kind: 'payments.importedSchemeAssigned', assigneeRole: 'MD', branchId: null, entityType: 'loan', entityId: l.id, href: `/loans/${l.id}`,
      params: { subHead: l.subHead, scheme: sch ? `${sch.code} (${sch.name}) v${v.schemeVersion}` : `v${v.schemeVersion}` },
      dedupeKey: `payments.importedSchemeAssigned:${l.id}`,
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'loan.imported_scheme_assigned', entityType: 'loan', entityId: l.id,
      before: { schemeId: null, schemeVersion: null, openingAnchor: null },
      after: { requestId: null, schemeId: v.schemeId, schemeVersion: v.schemeVersion, openingAnchor: v.openingAnchor }, reason: v.reason, ip: actor.ip,
    });
    return { loanId: l.id };
  });
}

/** (Requests raised before 3 Dec only.) The confirmed (COMPLETED) IMPORTED_SCHEME_ASSIGN `{ requestId }`: loans.scheme_id/version/opening_anchor set, event IMPORTED_SCHEME_ASSIGNED, audited. */
export async function applyImportedScheme(db: DbOrTx, actor: Actor, input: unknown): Promise<{ loanId: string }> {
  const v = parseInput(z.object({ requestId: z.uuid() }).strict(), input);
  return db.transaction(async (tx) => {
    const [r] = await tx.select().from(requests).where(eq(requests.id, v.requestId)).for('update');
    if (!r || r.type !== 'IMPORTED_SCHEME_ASSIGN') throw new NotFoundError('This request was not found.');
    if (r.raisedBy !== actor.staffId && !can(actor, 'importedLoans.assignScheme', { branchId: r.branchId })) throw new ForbiddenError();
    if (r.status !== 'COMPLETED') throw new ConflictError('A second MD has not confirmed this scheme yet.');
    if (r.withdrawnAt) throw new ConflictError(WITHDRAWN_APPROVAL_MESSAGE);
    await closeToCompleteItem(tx, r.id, actor.staffId); // P-I2: the raiser's "carry it out" item
    const d = importedSchemeAssignRequestDataSchema.parse(r.data);
    const [l] = await tx.select().from(loans).where(eq(loans.id, d.loanId)).for('update');
    if (!l) throw new NotFoundError('This loan was not found.');
    await assertAssignable(tx, l, d.schemeId, d.schemeVersion);
    await tx.update(loans).set({ schemeId: d.schemeId, schemeVersion: d.schemeVersion, openingAnchor: d.openingAnchor }).where(eq(loans.id, l.id));
    await tx.insert(customerEvents).values({
      customerId: l.customerId, kind: 'IMPORTED_SCHEME_ASSIGNED', actorStaffId: actor.staffId, entityType: 'loan', entityId: l.id,
      summary: toAuditJson({ subHead: l.subHead, ref: r.ref, schemeVersion: d.schemeVersion, openingAnchor: d.openingAnchor }) as Record<string, unknown>,
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'loan.imported_scheme_assigned', entityType: 'loan', entityId: l.id,
      before: { schemeId: null, schemeVersion: null, openingAnchor: null },
      after: { requestId: r.id, ref: r.ref, schemeId: d.schemeId, schemeVersion: d.schemeVersion, openingAnchor: d.openingAnchor }, reason: d.reason, ip: actor.ip,
    });
    return { loanId: l.id };
  });
}

/** A scheme's code and name for a summary line (null when unknown). */
export async function schemeLabel(db: DbOrTx, schemeId: string): Promise<{ code: string; name: string } | null> {
  if (!z.uuid().safeParse(schemeId).success) return null;
  const [s] = await db.select({ code: schemes.code, name: schemes.name }).from(schemes).where(eq(schemes.id, schemeId));
  return s ?? null;
}
