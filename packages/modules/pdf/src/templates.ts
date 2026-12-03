// Owner: 3a track E. Versioned, append-only document templates (MD-editable). Signatures of currentTemplate,
// listTemplateVersions and addTemplateVersion are the 3a contract; the rest are additions of this track.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { and, asc, desc, documentTemplateVersions, eq, isUniqueViolation, staff, type DbOrTx } from '@mmgc/db';
import {
  ALL_TEMPLATE_PLACEHOLDERS, REQUIRED_AGREEMENT_PLACEHOLDERS, REQUIRED_TEMPLATE_PLACEHOLDERS_3B, TEMPLATE_KINDS, TEMPLATE_LANGUAGES,
  TEMPLATE_PLACEHOLDERS_3A, TEMPLATE_PLACEHOLDERS_3B, isUuid, missingAgreementPlaceholders, templateBodySchema, templatePlaceholders,
  type CustomerLanguage, type TemplateKind,
} from '@mmgc/domain';
import { ConflictError, StaleEditError, ValidationError, assertCan, getSetting, parseInput, recordAudit, type Actor } from '@mmgc/platform';
import { mmgcLogoPng } from './layout';
import { renderAgreement } from './render';
import { sampleAgreementData } from './sample';
import { previewClosureSlip } from './render-closing';
import { previewPurchaseConsent } from './render-purchase';
import { previewPaymentReceipt } from './render-receipt';
import { previewTopUpAddendum } from './render-topup';
import type { Branding, TemplateVersionRow } from './types';

const columns = {
  id: documentTemplateVersions.id,
  kind: documentTemplateVersions.kind,
  language: documentTemplateVersions.language,
  version: documentTemplateVersions.version,
  body: documentTemplateVersions.body,
  isDraft: documentTemplateVersions.isDraft,
  note: documentTemplateVersions.note,
  createdByName: staff.name,
  createdAt: documentTemplateVersions.createdAt,
};

const selectRows = (db: DbOrTx) =>
  db.select(columns).from(documentTemplateVersions).leftJoin(staff, eq(staff.id, documentTemplateVersions.createdBy));

/** Highest version for (kind, language); falls back to 'en' when the language has none; null when none at all. */
export async function currentTemplate(db: DbOrTx, kind: TemplateKind, language: CustomerLanguage): Promise<TemplateVersionRow | null> {
  for (const lang of language === 'en' ? (['en'] as const) : ([language, 'en'] as const)) {
    const [row] = await selectRows(db)
      .where(and(eq(documentTemplateVersions.kind, kind), eq(documentTemplateVersions.language, lang)))
      .orderBy(desc(documentTemplateVersions.version))
      .limit(1);
    if (row) return row;
  }
  return null;
}

/**
 * The MD's latest FINAL version of `kind` in the customer's language, else the latest FINAL in English; null when there is
 * none. Final review P-I6: a newer DRAFT never hides a FINAL (currentTemplate returns the highest version, drafts
 * included), and a Tamil draft never hides the English FINAL. Render with the row's own `language`.
 */
export async function latestFinalTemplate(db: DbOrTx, kind: TemplateKind, language: CustomerLanguage): Promise<TemplateVersionRow | null> {
  for (const lang of language === 'en' ? (['en'] as const) : ([language, 'en'] as const)) {
    const [row] = await selectRows(db)
      .where(and(eq(documentTemplateVersions.kind, kind), eq(documentTemplateVersions.language, lang), eq(documentTemplateVersions.isDraft, false)))
      .orderBy(desc(documentTemplateVersions.version))
      .limit(1);
    if (row) return row;
  }
  return null;
}

/**
 * Decision Q4 (30 Nov 2026): no loan is booked with a draft agreement. Decision 6.2 (provisional answers, 1 Dec 2026): nor with
 * one that lacks the customer name, loan number, amount and jewel list (and the scheme terms).
 */
export const NO_FINAL_AGREEMENT_MESSAGE =
  'The MD must publish a final loan agreement first, with the customer name, loan number, amount, jewel list and scheme terms.';

/**
 * The agreement version a NEW loan pins (booking, and the fallback for an older loan without a pinned version) —
 * security I-1 + decision Q4 (30 Nov 2026): an MD's DRAFT never applies to a loan.
 *   1. the latest FINAL version in the customer's language;
 *   2. else the latest FINAL version in English;
 *   3. else null: booking is refused (NO_FINAL_AGREEMENT_MESSAGE). Drafts are for Preview only.
 * Decision 6.2: when the latest FINAL version (in that order) lacks a required placeholder (a version published before
 * the rule), the answer is null too — the MD must publish a complete one; an older version is never used instead.
 */
export async function agreementForBooking(db: DbOrTx, language: CustomerLanguage): Promise<TemplateVersionRow | null> {
  for (const lang of language === 'en' ? (['en'] as const) : ([language, 'en'] as const)) {
    const [row] = await selectRows(db)
      .where(and(eq(documentTemplateVersions.kind, 'LOAN_AGREEMENT'), eq(documentTemplateVersions.language, lang), eq(documentTemplateVersions.isDraft, false)))
      .orderBy(desc(documentTemplateVersions.version))
      .limit(1);
    if (row) return missingAgreementPlaceholders(row.body).length === 0 ? row : null;
  }
  return null;
}

/** One version by id (a loan's pinned agreement version); null when there is none. */
export async function templateVersionById(db: DbOrTx, id: string): Promise<TemplateVersionRow | null> {
  if (!isUuid(id)) return null;
  const [row] = await selectRows(db).where(eq(documentTemplateVersions.id, id));
  return row ?? null;
}

/** templates.manage */
export async function listTemplateVersions(db: DbOrTx, actor: Actor, kind: TemplateKind): Promise<TemplateVersionRow[]> {
  assertCan(actor, 'templates.manage');
  return selectRows(db)
    .where(eq(documentTemplateVersions.kind, kind))
    .orderBy(asc(documentTemplateVersions.language), desc(documentTemplateVersions.version));
}

/**
 * Kinds whose wording an MD edits. The appraisal slip, payout receipt, part-release slip and foreclosure quote have a
 * fixed layout. Stage 3b's MD-worded kinds (receipt, closure slip, top-up addendum, purchase consent form, purchase
 * slip) preview through their track's renderer (render-*.ts).
 */
export const EDITABLE_TEMPLATE_KINDS = [
  'LOAN_AGREEMENT', 'PAYMENT_RECEIPT', 'CLOSURE_SLIP', 'TOPUP_ADDENDUM', 'PURCHASE_CONSENT', 'PURCHASE_SLIP', 'TAKEOVER_ACK',
] as const satisfies readonly TemplateKind[];
type EditableKind = (typeof EDITABLE_TEMPLATE_KINDS)[number];

/** Placeholders each editable kind may use (the agreement is rendered from the loan, so payout details are not available). */
export const TEMPLATE_PLACEHOLDERS_BY_KIND: Record<EditableKind, readonly string[]> = {
  LOAN_AGREEMENT: TEMPLATE_PLACEHOLDERS_3A.filter((p) => p !== 'payoutMode' && p !== 'payoutReference'),
  ...TEMPLATE_PLACEHOLDERS_3B,
};

/**
 * Placeholders a kind must contain: the agreement states every scheme rule the loan is charged by and (decision 6.2)
 * the customer name, loan number, amount and jewel list; the purchase consent form shows the jewels, weight, rate,
 * deductions and net (spec §1 decision).
 */
export const REQUIRED_PLACEHOLDERS: Record<EditableKind, readonly string[]> = {
  LOAN_AGREEMENT: REQUIRED_AGREEMENT_PLACEHOLDERS,
  ...REQUIRED_TEMPLATE_PLACEHOLDERS_3B,
};

const isEditable = (k: TemplateKind): k is (typeof EDITABLE_TEMPLATE_KINDS)[number] => (EDITABLE_TEMPLATE_KINDS as readonly string[]).includes(k);

/** Placeholder validation for a body of `kind`; returns the trimmed body or throws ValidationError (field `body`). */
export function validateTemplateBody(kind: TemplateKind, body: string): string {
  const bad = (message: string): never => {
    throw new ValidationError(message, { body: message });
  };
  if (!isEditable(kind)) bad('This document has a fixed layout. Its wording cannot be changed.');
  const allowed = TEMPLATE_PLACEHOLDERS_BY_KIND[kind as EditableKind];
  const unknown = templatePlaceholders(body).filter((p) => !ALL_TEMPLATE_PLACEHOLDERS.includes(p));
  if (unknown.length) bad(`Unknown placeholder ${unknown.map((p) => `{{${p}}}`).join(', ')}. Use only the listed placeholders.`);
  const what = kind === 'LOAN_AGREEMENT' ? 'the loan agreement' : 'this document';
  const notHere = templatePlaceholders(body).filter((p) => !allowed.includes(p));
  if (notHere.length) bad(`${notHere.map((p) => `{{${p}}}`).join(', ')} cannot be used in ${what}. Use only the listed placeholders.`);
  const parsed = templateBodySchema.safeParse(body);
  if (!parsed.success) bad(parsed.error.issues[0]?.message ?? 'Please check the template.');
  const missing = REQUIRED_PLACEHOLDERS[kind as EditableKind].filter((p) => !templatePlaceholders(body).includes(p));
  if (missing.length) {
    bad(kind === 'LOAN_AGREEMENT'
      ? `The agreement must include ${missing.map((p) => `{{${p}}}`).join(', ')}: the customer name, loan number, amount, jewel list and every interest rule the loan is charged by.`
      : `${what[0]!.toUpperCase()}${what.slice(1)} must include ${missing.map((p) => `{{${p}}}`).join(', ')}.`);
  }
  return parsed.data!;
}

const addSchema = z.object({
  kind: z.enum(TEMPLATE_KINDS, 'Choose the document'),
  language: z.enum(TEMPLATE_LANGUAGES, 'Choose the language'),
  body: z.string('Enter the wording').max(50_000, 'The template is too long'),
  isDraft: z.boolean(),
  note: z.string().trim().max(500, 'Keep the note under 500 characters').nullish(),
  /** The highest version the editor was showing for (kind, language); 0 when there was none. */
  expectedVersion: z.number().int().min(0),
});

/**
 * Appends a version (templates.manage, MD): { kind, language, body (templateBodySchema), isDraft, note, expectedVersion }.
 * StaleEditError on an old expectedVersion; audit 'template.version_added'. Booked loans keep the version they pinned.
 */
export async function addTemplateVersion(db: DbOrTx, actor: Actor, input: unknown): Promise<{ id: string; version: number }> {
  assertCan(actor, 'templates.manage');
  const i = parseInput(addSchema, input);
  const body = validateTemplateBody(i.kind, i.body);
  const note = i.note ? i.note : null;
  try {
    return await db.transaction(async (tx) => {
      const [cur] = await tx
        .select({ version: documentTemplateVersions.version })
        .from(documentTemplateVersions)
        .where(and(eq(documentTemplateVersions.kind, i.kind), eq(documentTemplateVersions.language, i.language)))
        .orderBy(desc(documentTemplateVersions.version))
        .limit(1);
      if ((cur?.version ?? 0) !== i.expectedVersion) throw new StaleEditError();
      const version = i.expectedVersion + 1;
      const [row] = await tx
        .insert(documentTemplateVersions)
        .values({ kind: i.kind, language: i.language, version, body, isDraft: i.isDraft, note, createdBy: actor.staffId })
        .returning({ id: documentTemplateVersions.id });
      // The body is kept in the append-only table; the audit row records which text by its hash.
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'template.version_added', entityType: 'document_template', entityId: row!.id, ip: actor.ip,
        after: {
          kind: i.kind, language: i.language, version, isDraft: i.isDraft, note,
          bodySha256: createHash('sha256').update(body).digest('hex'), bodyLength: body.length,
        },
      });
      return { id: row!.id, version };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('Someone else just saved a new version of this template. Reload and try again.');
    throw e;
  }
}

/** Company branding for every PDF: the `company` setting and the bundled MMGC logo. */
export async function loadBranding(db: DbOrTx): Promise<Branding> {
  const c = await getSetting(db, 'company');
  return { companyName: c.name, companyLegalName: c.legalName, companyAddress: c.address, companyPhone: c.phone, logoPng: mmgcLogoPng() };
}

const previewSchema = z.object({
  kind: z.enum(TEMPLATE_KINDS, 'Choose the document'),
  language: z.enum(TEMPLATE_LANGUAGES, 'Choose the language'),
  body: z.string('Enter the wording').max(50_000, 'The template is too long'),
});

/**
 * templates.manage: renders unsaved wording with clearly fake sample data and the company branding, always with the
 * DRAFT watermark (a preview is never a real document). Same placeholder validation as saving.
 */
export async function previewTemplate(db: DbOrTx, actor: Actor, input: unknown): Promise<Uint8Array> {
  assertCan(actor, 'templates.manage');
  const i = parseInput(previewSchema, input);
  const body = validateTemplateBody(i.kind, i.body);
  const template: TemplateVersionRow = {
    id: '00000000-0000-0000-0000-000000000000', kind: i.kind, language: i.language, version: 0, body, isDraft: true, note: null,
    createdByName: null, createdAt: new Date(0),
  };
  const opts = { language: i.language, draft: true, branding: await loadBranding(db) };
  switch (i.kind) {
    case 'PAYMENT_RECEIPT': return previewPaymentReceipt(template, opts);
    case 'CLOSURE_SLIP': return previewClosureSlip(template, opts);
    case 'TOPUP_ADDENDUM': return previewTopUpAddendum(template, opts);
    case 'PURCHASE_CONSENT': case 'PURCHASE_SLIP': return previewPurchaseConsent(template, opts);
    default: return renderAgreement(sampleAgreementData(), template, opts);
  }
}
