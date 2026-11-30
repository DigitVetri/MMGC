'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { getAiProvider } from '@mmgc/ai';
import {
  acceptImport, confirmImportMapping, explainImportIssues, resolveImportIssue, resolveImportIssueGroup, suggestImportMapping,
  type CommitResult, type MappingSuggestion,
} from '@mmgc/imports';
import { ConflictError, ValidationError, type Actor } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, int, json, str } from '@/server/action';
import { importJobs, jobFailureMessage, runInWorker } from './_lib/jobs';
import { JobAlreadyRunningError, type ImportJobKind } from './_lib/job-registry';
import { importS3 } from './_lib/s3';

/**
 * Starts a heavy step in a worker thread and returns at once; the page shows progress and refreshes when it ends.
 * The outcome message is worked out here (translations stay in the web process).
 */
async function startJob(kind: ImportJobKind, actor: Actor, batchId: string, done: (result: unknown) => string) {
  const t = await getTranslations('import');
  try {
    // The page is dynamic and polls while the job runs, so no cache revalidation is needed when it ends.
    importJobs().start(kind, batchId, () => runInWorker({ kind, actor, batchId }), { done, failed: (e) => jobFailureMessage(e, t('job.failed')) });
  } catch (e) {
    if (e instanceof JobAlreadyRunningError) throw new ConflictError(t('job.alreadyRunning'));
    throw e;
  }
  return { message: t(`job.started.${kind}`) };
}

const refresh = (batchId: string) => {
  revalidatePath('/admin/import');
  if (/^[0-9a-f-]{36}$/i.test(batchId)) revalidatePath(`/admin/import/${batchId}`);
};

export async function confirmMappingAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'import.run', idempotency: { form: fd, action: 'import.map' } }, async (u, db) => {
    const payload = json(fd, 'payload') as { batchId?: string };
    await confirmImportMapping(db, u.actor, payload);
    refresh(String(payload.batchId ?? ''));
    return { message: (await getTranslations('import'))('mapping.saved') };
  });
}

/**
 * Asks the AI for the columns the rules could not map. Not idempotency-keyed (documented): it changes nothing — the
 * suggestions only fill the form for a person to confirm (each call is logged in ai_calls without the payload).
 */
export async function suggestWithAiAction(_p: ActionState<MappingSuggestion[]>, fd: FormData): Promise<ActionState<MappingSuggestion[]>> {
  return gatedAction({ permission: 'import.run', idempotency: false }, async (u, db) => {
    const ai = getAiProvider(db);
    if (!ai) throw new ValidationError((await getTranslations('import'))('mapping.aiOff'));
    const suggestions = await suggestImportMapping(db, importS3(), ai, u.actor, str(fd, 'batchId'));
    return { data: suggestions.filter((s) => s.source === 'AI') };
  });
}

export async function runChecksAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'import.run', idempotency: { form: fd, action: 'import.check' } }, async (u) => {
    const batchId = str(fd, 'batchId');
    const t = await getTranslations('import');
    return startJob('check', u.actor, batchId, () => t('actions.checked'));
  });
}

/**
 * AI explanations of the open issues. m8: deliberately unkeyed (idempotency: false), so no action transaction is held
 * open during the AI call; it changes nothing but the stored explanations, so a repeat only explains again.
 */
export async function explainAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'import.run', idempotency: false }, async (u, db) => {
    const t = await getTranslations('import');
    const ai = getAiProvider(db);
    if (!ai) throw new ValidationError(t('mapping.aiOff'));
    const batchId = str(fd, 'batchId');
    await explainImportIssues(db, ai, u.actor, batchId);
    refresh(batchId);
    return { message: t('actions.explained') };
  });
}

export async function resolveIssueAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'import.run', idempotency: { form: fd, action: 'import.resolve' } }, async (u, db) => {
    const action = str(fd, 'decision');
    const resolution = action === 'MAP_ALIAS'
      ? { action, staffId: str(fd, 'staffId'), reason: str(fd, 'reason') || undefined }
      : action === 'REOPEN' ? { action } : { action, reason: str(fd, 'reason') };
    await resolveImportIssue(db, u.actor, str(fd, 'issueId'), resolution);
    refresh(str(fd, 'batchId'));
    return { message: (await getTranslations('import'))('issues.decided') };
  });
}

export async function resolveGroupAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'import.run', idempotency: { form: fd, action: 'import.resolveGroup' } }, async (u, db) => {
    const batchId = str(fd, 'batchId');
    const n = await resolveImportIssueGroup(db, u.actor, { batchId, code: str(fd, 'code'), action: 'ACCEPT', reason: str(fd, 'reason') });
    refresh(batchId);
    return { message: (await getTranslations('import'))('issues.groupDone', { count: n }) };
  });
}

export async function dryRunAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'import.run', idempotency: { form: fd, action: 'import.dryRun' } }, async (u) => {
    const t = await getTranslations('import');
    return startJob('dryRun', u.actor, str(fd, 'batchId'), (r) => {
      const x = r as CommitResult;
      return t('actions.dryRunResult', { customers: x.customersCreated, loans: x.loansCreated, mismatches: x.mismatches.length });
    });
  });
}

export async function acceptAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'import.commit', idempotency: { form: fd, action: 'import.accept' } }, async (u, db) => {
    const batchId = str(fd, 'batchId');
    const version = int(fd, 'version');
    if (version === undefined) throw new ValidationError('The form could not be read. Reload the page and try again.');
    await acceptImport(db, u.actor, batchId, version);
    refresh(batchId);
    return { message: (await getTranslations('import'))('actions.accepted') };
  });
}

export async function commitAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'import.commit', idempotency: { form: fd, action: 'import.commit' } }, async (u) => {
    const t = await getTranslations('import');
    return startJob('commit', u.actor, str(fd, 'batchId'), (r) => {
      const x = r as CommitResult;
      return t('actions.committed', { customers: x.customersCreated, loans: x.loansCreated, aliases: x.aliasesCreated });
    });
  });
}
