'use server';
// Owner: 3a track E. One form, two buttons: "Preview" renders the unsaved wording with sample data (read-only, nothing
// stored, so no idempotency record); "Save" appends a version (idempotent per form submit).
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { addTemplateVersion, previewTemplate } from '@mmgc/pdf';
import type { ActionState } from '@/lib/action-state';
import { bool, gatedAction, int, str } from '@/server/action';
import { getDb } from '@/server/db';

export type TemplateActionData = { previewPdfBase64?: string; savedVersion?: number };

export async function templateAction(_p: ActionState<TemplateActionData>, fd: FormData): Promise<ActionState<TemplateActionData>> {
  const input = { kind: str(fd, 'kind'), language: str(fd, 'language'), body: str(fd, 'body') };
  if (str(fd, 'intent') === 'preview') {
    return gatedAction<TemplateActionData>({ permission: 'templates.manage', idempotency: false }, async (u) => {
      const bytes = await previewTemplate(getDb(), u.actor, input);
      return { data: { previewPdfBase64: Buffer.from(bytes).toString('base64') } };
    });
  }
  return gatedAction<TemplateActionData>({ permission: 'templates.manage', idempotency: { form: fd, action: 'template.addVersion' } }, async (u) => {
    const r = await addTemplateVersion(getDb(), u.actor, {
      ...input, isDraft: bool(fd, 'isDraft'), note: str(fd, 'note') || null, expectedVersion: int(fd, 'expectedVersion') ?? 0,
    });
    revalidatePath('/admin/templates');
    return { message: (await getTranslations('pdf'))('saved', { version: r.version }), data: { savedVersion: r.version } };
  });
}
