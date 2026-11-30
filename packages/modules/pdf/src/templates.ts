// Owner: 3a track E. Replace the bodies, keep the signatures.
import type { Db, DbOrTx } from '@mmgc/db';
import { notImplemented3a, type CustomerLanguage, type TemplateKind } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import type { TemplateVersionRow } from './types';

/** Highest version for (kind, language); falls back to 'en' when the language has none; null when none at all. */
export async function currentTemplate(_db: DbOrTx, _kind: TemplateKind, _language: CustomerLanguage): Promise<TemplateVersionRow | null> {
  return notImplemented3a('E', 'currentTemplate');
}

/** templates.manage */
export async function listTemplateVersions(_db: DbOrTx, _actor: Actor, _kind: TemplateKind): Promise<TemplateVersionRow[]> {
  return notImplemented3a('E', 'listTemplateVersions');
}

/**
 * Appends a version (templates.manage, MD): { kind, language, body (templateBodySchema), isDraft, note, expectedVersion }.
 * StaleEditError on an old expectedVersion; audit 'template.version_added'. Booked loans keep the version they pinned.
 */
export async function addTemplateVersion(_db: Db, _actor: Actor, _input: unknown): Promise<{ id: string; version: number }> {
  return notImplemented3a('E', 'addTemplateVersion');
}
