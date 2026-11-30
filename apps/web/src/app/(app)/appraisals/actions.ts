'use server';
// Owner: 3a track B. Server actions for the appraisal queue and workbench.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { WeightParseError, parseGramsStrict } from '@mmgc/domain';
import {
  GOLD_PHOTO_MAX_BYTES, addJewel, cancelAppraisal, completeAppraisal, deleteJewelPhotos, findDuplicateJewels, getAppraisal, removeJewel,
  prepareJewelPhoto, recordJewelPhoto, reopenAppraisal, startAppraisal, takeAppraisal, updateJewel, withdrawAppraisalRequest,
} from '@mmgc/lending';
import { getDb } from '@/server/db';
import { ValidationError } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, int, str } from '@/server/action';

const P = 'appraisal.create' as const;

function version(fd: FormData): number {
  const v = int(fd, 'expectedVersion');
  if (v === undefined) throw new ValidationError('The form could not be read. Reload the page and try again.');
  return v;
}

const refresh = (id: string) => {
  revalidatePath('/appraisals');
  revalidatePath(`/appraisals/${id}`);
};

export async function startAppraisalAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: P, idempotency: { form: fd, action: 'appraisal.start' } }, async (u, db) => {
    const { appraisalId } = await startAppraisal(db, u.actor, { customerId: str(fd, 'customer') });
    revalidatePath('/appraisals');
    redirect(`/appraisals/${appraisalId}`);
  });
}

export async function takeAppraisalAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: P, idempotency: { form: fd, action: 'appraisal.take' } }, async (u, db) => {
    const id = str(fd, 'appraisalId');
    await takeAppraisal(db, u.actor, id, version(fd));
    refresh(id);
    redirect(`/appraisals/${id}`);
  });
}

/** Grams typed by staff → mg, strictly ("12,345" is refused, never guessed), as a field error. */
function grams(fd: FormData, name: string, field: string, optional = false): number {
  const raw = str(fd, name);
  if (optional && raw.trim() === '') return 0;
  try {
    return parseGramsStrict(raw);
  } catch (e) {
    if (e instanceof WeightParseError) throw new ValidationError('Please correct the highlighted fields.', { [field]: e.message });
    throw e;
  }
}

const num = (fd: FormData, name: string): number | null => {
  const v = str(fd, name).trim();
  return v === '' ? null : /^\d{1,3}$/.test(v) ? Number(v) : Number.NaN;
};

function jewelInput(fd: FormData) {
  const errors: Record<string, string> = {};
  let grossMg = 0;
  let stoneMg = 0;
  try { grossMg = grams(fd, 'gross', 'grossMg'); } catch (e) { if (e instanceof ValidationError) Object.assign(errors, e.fieldErrors); else throw e; }
  try { stoneMg = grams(fd, 'stone', 'stoneMg', true); } catch (e) { if (e instanceof ValidationError) Object.assign(errors, e.fieldErrors); else throw e; }
  if (Object.keys(errors).length) throw new ValidationError('Please correct the highlighted fields.', errors);
  return {
    description: str(fd, 'description'), category: str(fd, 'category'), grossMg, stoneMg,
    declaredPurityPpt: num(fd, 'declared'), testedPurityPpt: num(fd, 'tested'), purityPpt: num(fd, 'valuedAt'),
    testMethod: str(fd, 'testMethod'), purityOverrideReason: str(fd, 'overrideReason') || null, huid: str(fd, 'huid') || null,
  };
}

export async function addJewelAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: P, idempotency: { form: fd, action: 'appraisal.addJewel' } }, async (u, db) => {
    const id = str(fd, 'appraisalId');
    await addJewel(db, u.actor, id, jewelInput(fd));
    refresh(id);
    return { message: (await getTranslations('appraisal'))('jewels.added') };
  });
}

export async function updateJewelAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: P, idempotency: { form: fd, action: 'appraisal.updateJewel' } }, async (u, db) => {
    const id = str(fd, 'appraisalId');
    await updateJewel(db, u.actor, str(fd, 'jewelId'), jewelInput(fd), version(fd));
    refresh(id);
    return { message: (await getTranslations('appraisal'))('jewels.saved') };
  });
}

export async function removeJewelAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: P, idempotency: { form: fd, action: 'appraisal.removeJewel' } }, async (u, db, ctx) => {
    const id = str(fd, 'appraisalId');
    const { photoKeys } = await removeJewel(db, u.actor, str(fd, 'jewelId'));
    // The photos go only once the removal has committed (best effort; the audit row lists the keys).
    ctx.afterCommit({ name: 'appraisal.deleteJewelPhotos', run: () => deleteJewelPhotos(photoKeys) });
    refresh(id);
    return { message: (await getTranslations('appraisal'))('jewels.removed') };
  });
}

/**
 * Returns only HOW MANY other customers have a jewel with the same photo (duplicate hook): the appraiser is told to
 * expect a check; who they are goes to Compliance (action item appraisal.duplicatePhoto).
 */
export async function addPhotoAction(_p: ActionState<{ duplicates: number }>, fd: FormData): Promise<ActionState<{ duplicates: number }>> {
  return gatedAction({
    permission: P,
    idempotency: { form: fd, action: 'appraisal.addPhoto' },
    // Final review M2 (N3/I6): the checks and the storage write run before the keyed transaction opens; the body does
    // database work only. (Content-named key: a replay stores the same object again, harmlessly.)
    prepare: async (u) => {
      const file = fd.get('photo');
      if (!(file instanceof File)) throw new ValidationError('Choose a photo.', { photo: 'Choose a photo' });
      // Refuse an oversized upload before reading it into memory.
      if (file.size > GOLD_PHOTO_MAX_BYTES) throw new ValidationError('The photo is larger than 10 MB.', { photo: 'The photo is larger than 10 MB' });
      return prepareJewelPhoto(getDb(), u.actor, str(fd, 'jewelId'), { bytes: new Uint8Array(await file.arrayBuffer()), mime: file.type });
    },
  }, async (u, db, ctx) => {
    const id = str(fd, 'appraisalId');
    const r = await recordJewelPhoto(db, u.actor, ctx.prepared);
    const a = await getAppraisal(db, u.actor, id);
    const hits = await findDuplicateJewels(db, u.actor, r.sha256, a.customerId);
    refresh(id);
    return { message: (await getTranslations('appraisal'))('jewels.photoAdded'), data: { duplicates: new Set(hits.map((h) => h.customerId)).size } };
  });
}

export async function completeAppraisalAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: P, idempotency: { form: fd, action: 'appraisal.complete' } }, async (u, db) => {
    const id = str(fd, 'appraisalId');
    await completeAppraisal(db, u.actor, id, version(fd));
    refresh(id);
    return { message: (await getTranslations('appraisal'))('complete.done') };
  });
}

export async function reopenAppraisalAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: P, idempotency: { form: fd, action: 'appraisal.reopen' } }, async (u, db) => {
    const id = str(fd, 'appraisalId');
    await reopenAppraisal(db, u.actor, id, version(fd));
    refresh(id);
    return { message: (await getTranslations('appraisal'))('complete.reopened') };
  });
}

export async function cancelAppraisalAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: P, idempotency: { form: fd, action: 'appraisal.cancel' } }, async (u, db) => {
    const id = str(fd, 'appraisalId');
    await cancelAppraisal(db, u.actor, id, str(fd, 'reason'));
    refresh(id);
    return { message: (await getTranslations('appraisal'))('cancel.done') };
  });
}

export async function withdrawRequestAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'requests.raise', idempotency: { form: fd, action: 'appraisal.withdraw' } }, async (u, db) => {
    const id = str(fd, 'appraisalId');
    await withdrawAppraisalRequest(db, u.actor, id, str(fd, 'reason'));
    refresh(id);
    return { message: (await getTranslations('appraisal'))('withdraw.done') };
  });
}
