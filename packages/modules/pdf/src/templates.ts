// Owner: 3a track E. Versioned, append-only document templates (MD-editable). Signatures of currentTemplate,
// listTemplateVersions and addTemplateVersion are the 3a contract; the rest are additions of this track.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { and, asc, desc, documentTemplateVersions, eq, isUniqueViolation, staff, type DbOrTx } from '@mmgc/db';
import {
  TEMPLATE_KINDS, TEMPLATE_LANGUAGES, TEMPLATE_PLACEHOLDERS_3A, isUuid, templateBodySchema, templatePlaceholders,
  type CustomerLanguage, type TemplateKind,
} from '@mmgc/domain';
import { ConflictError, StaleEditError, ValidationError, assertCan, getSetting, parseInput, recordAudit, type Actor } from '@mmgc/platform';
import { mmgcLogoPng } from './layout';
import { renderAgreement } from './render';
import { sampleAgreementData } from './sample';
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
 * The agreement version a NEW loan pins (booking, and the fallback for an older loan without a pinned version) —
 * security I-1: an MD's work-in-progress DRAFT never replaces approved wording.
 *   1. the latest FINAL version in the customer's language;
 *   2. else the latest FINAL version in English.
 * Drafts stay usable through Preview.
 */
export async function agreementForBooking(db: DbOrTx, language: CustomerLanguage): Promise<TemplateVersionRow | null> {
  for (const lang of language === 'en' ? (['en'] as const) : ([language, 'en'] as const)) {
    const [row] = await selectRows(db)
      .where(and(eq(documentTemplateVersions.kind, 'LOAN_AGREEMENT'), eq(documentTemplateVersions.language, lang), eq(documentTemplateVersions.isDraft, false)))
      .orderBy(desc(documentTemplateVersions.version))
      .limit(1);
    if (row) return row;
  }
  // ---- PENDING product-owner decision Q4: which agreement applies when no FINAL version exists (in the customer's
  // language or English). Until it is answered, today's behaviour is kept: the newest version, drafts included, in the
  // customer's language, else English (it prints with the DRAFT watermark). Replace this line with the decided rule. ----
  return currentTemplate(db, 'LOAN_AGREEMENT', language);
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

/** Kinds whose wording an MD edits. The appraisal slip and payout receipt have a fixed layout (renderAppraisalSlip/Receipt). */
export const EDITABLE_TEMPLATE_KINDS = ['LOAN_AGREEMENT'] as const satisfies readonly TemplateKind[];

/** Placeholders each editable kind may use (the agreement is rendered from the loan, so payout details are not available). */
export const TEMPLATE_PLACEHOLDERS_BY_KIND: Record<(typeof EDITABLE_TEMPLATE_KINDS)[number], readonly string[]> = {
  LOAN_AGREEMENT: TEMPLATE_PLACEHOLDERS_3A.filter((p) => p !== 'payoutMode' && p !== 'payoutReference'),
};

/** Placeholders a kind must contain: the agreement states every scheme rule the loan is charged by. */
export const REQUIRED_PLACEHOLDERS: Record<(typeof EDITABLE_TEMPLATE_KINDS)[number], readonly string[]> = {
  LOAN_AGREEMENT: ['schemeTerms'],
};

const isEditable = (k: TemplateKind): k is (typeof EDITABLE_TEMPLATE_KINDS)[number] => (EDITABLE_TEMPLATE_KINDS as readonly string[]).includes(k);

/** Placeholder validation for a body of `kind`; returns the trimmed body or throws ValidationError (field `body`). */
export function validateTemplateBody(kind: TemplateKind, body: string): string {
  const bad = (message: string): never => {
    throw new ValidationError(message, { body: message });
  };
  if (!isEditable(kind)) bad('The appraisal slip and payout receipt have a fixed layout. Only the loan agreement wording can be changed.');
  const allowed = TEMPLATE_PLACEHOLDERS_BY_KIND[kind as (typeof EDITABLE_TEMPLATE_KINDS)[number]];
  const unknown = templatePlaceholders(body).filter((p) => !(TEMPLATE_PLACEHOLDERS_3A as readonly string[]).includes(p));
  if (unknown.length) bad(`Unknown placeholder ${unknown.map((p) => `{{${p}}}`).join(', ')}. Use only the listed placeholders.`);
  const notHere = templatePlaceholders(body).filter((p) => !allowed.includes(p));
  if (notHere.length) bad(`${notHere.map((p) => `{{${p}}}`).join(', ')} cannot be used in the loan agreement. Use only the listed placeholders.`);
  const parsed = templateBodySchema.safeParse(body);
  if (!parsed.success) bad(parsed.error.issues[0]?.message ?? 'Please check the template.');
  const missing = REQUIRED_PLACEHOLDERS[kind as (typeof EDITABLE_TEMPLATE_KINDS)[number]].filter((p) => !templatePlaceholders(body).includes(p));
  if (missing.length) bad(`The agreement must include ${missing.map((p) => `{{${p}}}`).join(', ')}, so it states every interest rule the loan is charged by.`);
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
  return renderAgreement(sampleAgreementData(), template, { language: i.language, draft: true, branding: await loadBranding(db) });
}
