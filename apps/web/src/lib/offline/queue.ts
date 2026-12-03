// Owner: Stage 4 track C. The runner's offline queue: add a step (with its photos) in one IndexedDB transaction, list
// them in the order done, remove the ones the server has recorded, keep the last outcomes, and clear everything at
// sign-out (unsent steps excepted: they stay for their owner) or when another staff member takes the phone over.
import { META, openFieldDb, type FieldDb, type QueuedAction, type QueuedPhoto, type SyncOutcome } from './db';

/** How many finished steps the phone keeps to show ("sent", "sent to the OH"). */
export const OUTCOMES_KEPT = 20;
/** The server's upload limit for one custody photo (the payout lot-photo rules): refused on the phone before queueing. */
export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

export class QueuePhotoError extends Error {
  constructor(readonly code: 'TOO_LARGE' | 'TYPE' | 'NONE') {
    super(code);
    this.name = 'QueuePhotoError';
  }
}

export interface NewStep {
  kind: QueuedAction['kind'];
  staffId: string;
  payload: Record<string, unknown>;
  label: string;
  /** RECEIVE_HANDOVER: the photos of the whole lot (≥ 1), for this lot and hand-over. */
  photos?: { blob: Blob; lotId: string; scopeId: string }[];
  /** Tests pass fixed ids / clocks. */
  id?: string;
  now?: Date;
}

/** Adds one step and its photos (all or nothing). Returns the stored step. */
export async function enqueueStep(db: FieldDb, step: NewStep): Promise<QueuedAction> {
  if ((step.kind === 'RECEIVE_HANDOVER' || step.kind === 'COLLECTION') && !step.photos?.length) throw new QueuePhotoError('NONE');
  for (const p of step.photos ?? []) {
    if (!(PHOTO_TYPES as readonly string[]).includes(p.blob.type)) throw new QueuePhotoError('TYPE');
    if (p.blob.size > PHOTO_MAX_BYTES) throw new QueuePhotoError('TOO_LARGE');
  }
  const action: QueuedAction = {
    id: step.id ?? crypto.randomUUID(), kind: step.kind, staffId: step.staffId, deviceRecordedAt: (step.now ?? new Date()).toISOString(),
    payload: step.payload, label: step.label,
  };
  const tx = db.transaction(['actions', 'photos'], 'readwrite');
  const seq = await tx.objectStore('actions').add(action);
  for (const p of step.photos ?? []) {
    const photo: QueuedPhoto = { id: crypto.randomUUID(), actionId: action.id, lotId: p.lotId, scopeId: p.scopeId, mime: p.blob.type, blob: p.blob, key: null };
    await tx.objectStore('photos').add(photo);
  }
  await tx.done;
  return { ...action, seq };
}

/** Every queued step, oldest first (the order the server applies them in). */
export async function listQueued(db: FieldDb): Promise<QueuedAction[]> {
  return db.getAll('actions');
}

export const countQueued = (db: FieldDb): Promise<number> => db.count('actions');

/** The photos of one step, in the order taken. */
export async function photosOf(db: FieldDb, actionId: string): Promise<QueuedPhoto[]> {
  return db.getAllFromIndex('photos', 'byAction', actionId);
}

/** Records the stored key of an uploaded photo (so a retry never uploads it twice). */
export async function setPhotoKey(db: FieldDb, photoId: string, key: string): Promise<void> {
  const tx = db.transaction('photos', 'readwrite');
  const p = await tx.store.get(photoId);
  if (p) await tx.store.put({ ...p, key });
  await tx.done;
}

/** Removes steps the server has recorded (applied, conflict or rejected), with their photos, and keeps their outcomes. */
export async function finishSteps(db: FieldDb, outcomes: SyncOutcome[]): Promise<void> {
  if (!outcomes.length) return;
  const tx = db.transaction(['actions', 'photos', 'meta'], 'readwrite');
  for (const o of outcomes) {
    const seq = await tx.objectStore('actions').index('byId').getKey(o.id);
    if (seq !== undefined) await tx.objectStore('actions').delete(seq);
    for (const pk of await tx.objectStore('photos').index('byAction').getAllKeys(o.id)) await tx.objectStore('photos').delete(pk);
  }
  const before = ((await tx.objectStore('meta').get(META.outcomes)) as SyncOutcome[] | undefined) ?? [];
  await tx.objectStore('meta').put([...[...outcomes].reverse(), ...before].slice(0, OUTCOMES_KEPT), META.outcomes);
  await tx.done;
}

export async function listOutcomes(db: FieldDb): Promise<SyncOutcome[]> {
  return ((await db.get('meta', META.outcomes)) as SyncOutcome[] | undefined) ?? [];
}

export async function saveSnapshot(db: FieldDb, snapshot: unknown): Promise<void> {
  await db.put('meta', snapshot, META.snapshot);
}

export async function loadSnapshot<T>(db: FieldDb): Promise<T | null> {
  return ((await db.get('meta', META.snapshot)) as T | undefined) ?? null;
}

/** Removes everything this app keeps on the phone (steps, photos, snapshot, outcomes, owner). */
export async function clearQueue(db: FieldDb): Promise<void> {
  const tx = db.transaction(['actions', 'photos', 'meta'], 'readwrite');
  await Promise.all([tx.objectStore('actions').clear(), tx.objectStore('photos').clear(), tx.objectStore('meta').clear(), tx.done]);
}

/**
 * The phone belongs to whoever is signed in — but another person's unsent gold steps are never removed (review C-I2:
 * they record gold that physically moved). While the previous person's steps wait, this returns how many, and the field
 * app blocks field work on this phone until that person signs in here and sends them (the server refuses another
 * person's steps anyway). With nothing of theirs waiting, the new person takes the phone over: the old snapshot and
 * outcomes go. Returns the number of the previous person's steps still waiting (0 = the phone is this person's).
 */
export async function ensureOwner(db: FieldDb, staffId: string): Promise<number> {
  const owner = (await db.get('meta', META.owner)) as string | undefined;
  if (owner === staffId) return 0;
  const theirs = (await listQueued(db)).filter((a) => a.staffId !== staffId).length;
  if (theirs > 0) return theirs;
  await clearQueue(db);
  await db.put('meta', staffId, META.owner);
  return 0;
}

/** Sign-out with steps still waiting: keep the steps, their photos and the owner; drop the snapshot and the outcomes. */
export async function clearAllButQueued(db: FieldDb): Promise<void> {
  const owner = await db.get('meta', META.owner);
  await db.clear('meta');
  if (owner !== undefined) await db.put('meta', owner, META.owner);
}

/**
 * Sign-out: removes everything the field app keeps on this phone. Safe when the store was never opened or storage is
 * blocked (nothing was kept there either).
 */
export async function clearOfflineData(open: () => Promise<FieldDb> = () => openFieldDb()): Promise<void> {
  let db: FieldDb | null = null;
  try {
    db = await open();
    await clearQueue(db);
  } catch {
    // Blocked or unavailable storage: nothing was stored.
  } finally {
    db?.close();
  }
}
