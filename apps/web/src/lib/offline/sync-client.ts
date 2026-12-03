// Owner: Stage 4 track C. Sends the runner's queued steps when there is a signal, in the order they were done:
//  1. each step's photos go up first through track A's POST /custody/photos (multipart: file, lotId, scopeId,
//     idempotencyKey → { ok, key }); a photo already stored is never sent again (its key is kept on the phone);
//  2. the steps whose photos are stored go to POST /custody/sync (JSON, same-origin, the session) — at most 50 a time;
//     a receipt whose photo the server refused for good goes too, flagged `photosRefused` without photos (review C1);
//  3. a step the server recorded (APPLIED, CONFLICT — sent to the OH —, REJECTED) leaves the queue and its outcome is
//     kept to show; a step the server holds back (a setting to set, try again) and every later one stay queued.
// No signal, an ended sign-in or a server error never loses a step: it stays queued and is tried again.
import type { FieldDb, QueuedAction, QueuedPhoto, SyncOutcome } from './db';
import { openFieldDb } from './db';
import { clearAllButQueued, clearQueue, finishSteps, listQueued, photosOf, setPhotoKey } from './queue';

export const SYNC_URL = '/custody/sync';
export const PHOTO_URL = '/custody/photos';
/** The server takes at most 50 steps per call (syncBatchSchema). */
export const SYNC_BATCH_MAX = 50;

export type StopReason = 'OFFLINE' | 'SIGNED_OUT' | 'WAITING_FOR_SETTING' | 'TRY_AGAIN' | 'REFUSED';

export interface SyncReport {
  /** Steps the server recorded in this run (newest last). */
  sent: SyncOutcome[];
  /** Why sending stopped with steps still queued (null: the queue is empty). */
  stopped: { reason: StopReason; message: string | null } | null;
  remaining: number;
}

interface ServerAction { id: string; result: 'APPLIED' | 'CONFLICT' | 'REJECTED'; reason: string | null }
interface ServerReply {
  ok: boolean;
  message?: string;
  /** /custody/photos: the stored key. */
  key?: unknown;
  actions?: ServerAction[];
  pending?: { id: string; code: 'WAITING_FOR_SETTING' | 'TRY_AGAIN'; message: string } | null;
}

type Upload = { ok: true; key: string } | { ok: false; stop: StopReason; message: string | null; definitive: boolean };

const statusStop = (status: number): StopReason => (status === 401 ? 'SIGNED_OUT' : status >= 500 ? 'TRY_AGAIN' : 'REFUSED');

async function readJson(res: Response): Promise<ServerReply | null> {
  try {
    return (await res.json()) as ServerReply;
  } catch {
    return null;
  }
}

/** The photo's idempotency key: its own id without dashes (32 characters), so a retry stores it once. */
export const photoIdempotencyKey = (photo: Pick<QueuedPhoto, 'id'>) => photo.id.replace(/-/g, '');

async function uploadPhoto(doFetch: typeof fetch, photo: QueuedPhoto): Promise<Upload> {
  const fd = new FormData();
  fd.set('lotId', photo.lotId);
  fd.set('scopeId', photo.scopeId);
  fd.set('idempotencyKey', photoIdempotencyKey(photo));
  fd.set('file', new File([photo.blob], `lot.${photo.mime.split('/')[1] ?? 'jpg'}`, { type: photo.mime }));
  let res: Response;
  try {
    res = await doFetch(PHOTO_URL, { method: 'POST', body: fd, credentials: 'same-origin' });
  } catch {
    return { ok: false, stop: 'OFFLINE', message: null, definitive: false };
  }
  const body = await readJson(res);
  if (res.ok && body?.ok && typeof body.key === 'string') return { ok: true, key: body.key };
  const stop = statusStop(res.status);
  // A refusal (400 / 403 / 404 / 409 / 413 / 415) will not change on a retry; 401 / 5xx might.
  return { ok: false, stop, message: body?.message ?? null, definitive: stop === 'REFUSED' };
}

/**
 * The step as the server takes it, with the stored photo keys of a receipt. `photosRefused`: the photo route refused this
 * receipt's photo for good — the step still goes, without photos and flagged, so the server records it (a conflict or a
 * rejection sent to the OH): gold the runner holds is never left unrecorded (review C1).
 */
function wireStep(a: QueuedAction, photoKeys: string[], photosRefused = false) {
  return {
    id: a.id, kind: a.kind, deviceRecordedAt: a.deviceRecordedAt, staffId: a.staffId,
    ...(photosRefused ? { photosRefused: true as const } : {}),
    payload: a.kind === 'RECEIVE_HANDOVER' ? { ...a.payload, photoKeys: photosRefused ? [] : photoKeys }
      : a.kind === 'COLLECTION' ? { ...a.payload, photoKeys } : a.payload,
  };
}

const outcome = (a: QueuedAction, result: SyncOutcome['result'], reason: string | null, now: Date): SyncOutcome =>
  ({ id: a.id, kind: a.kind, label: a.label, result, reason, at: now.toISOString() });

/** Sends of this page, one after another (the fallback when the browser has no Web Locks). */
let sending: Promise<unknown> = Promise.resolve();

/**
 * One send at a time on this phone (final review I2): the field screen, sign-out and another tab each start their own
 * send; run together, the same photo went up twice and the second upload's "still being saved" turned a good receipt into
 * a refused one. Web Locks serialise across tabs; without them, sends of this page queue behind each other.
 */
function oneAtATime<T>(run: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
  if (locks?.request) return locks.request('mmgc-field-sync', run) as Promise<T>;
  const next = sending.then(run, run);
  sending = next.catch(() => undefined);
  return next;
}

/**
 * One send of the queue (call it when the phone comes back online, after a new step, or from the "Send now" button).
 * Never throws for a network or server problem: the report says why it stopped. Sends take turns (oneAtATime).
 */
export function syncQueue(db: FieldDb, opts: { fetch?: typeof fetch; now?: () => Date } = {}): Promise<SyncReport> {
  return oneAtATime(() => sendQueue(db, opts));
}

async function sendQueue(db: FieldDb, opts: { fetch?: typeof fetch; now?: () => Date }): Promise<SyncReport> {
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? (() => new Date());
  const sent: SyncOutcome[] = [];
  for (let round = 0; round < 100; round++) {
    const queued = await listQueued(db);
    if (!queued.length) return { sent, stopped: null, remaining: 0 };

    // 1. Photos first, in order; the steps ready to send are the prefix whose photos are all stored.
    const ready: ReturnType<typeof wireStep>[] = [];
    let stop: SyncReport['stopped'] = null;
    for (const a of queued) {
      if (ready.length >= SYNC_BATCH_MAX) break;
      const keys: string[] = [];
      let notSent: string | null = null;
      for (const p of await photosOf(db, a.id)) {
        if (p.key) { keys.push(p.key); continue; }
        const up = await uploadPhoto(doFetch, p);
        if (up.ok) {
          await setPhotoKey(db, p.id, up.key);
          keys.push(up.key);
        } else if (up.definitive) {
          notSent = up.message;
          break;
        } else {
          stop = { reason: up.stop, message: up.message };
          break;
        }
      }
      if (stop) break;
      if (notSent !== null && a.kind === 'RECEIVE_HANDOVER') {
        // The server refused this receipt's photo for good (e.g. the hand-over is no longer open): the step is still
        // sent, flagged and without photos, so the server records why (conflict / rejection, the OH told).
        ready.push(wireStep(a, [], true));
        continue;
      }
      if (notSent !== null) {
        // Another step whose photo was refused for good (no such step today: only receipts carry photos): it leaves
        // the queue with the server's words; the phone tells the runner to tell their OH.
        if (ready.length) break; // send the earlier steps first, keeping the order
        const o = outcome(a, 'NOT_SENT', notSent, now());
        await finishSteps(db, [o]);
        sent.push(o);
        continue;
      }
      ready.push(wireStep(a, keys));
    }
    if (!ready.length) {
      if (stop) return { sent, stopped: stop, remaining: (await listQueued(db)).length };
      continue;
    }

    // 2. The ready steps, in order.
    let res: Response;
    try {
      res = await doFetch(SYNC_URL, {
        method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ actions: ready }),
      });
    } catch {
      return { sent, stopped: { reason: 'OFFLINE', message: null }, remaining: queued.length };
    }
    const body = await readJson(res);
    if (!res.ok || !body?.ok || !Array.isArray(body.actions)) {
      return { sent, stopped: { reason: statusStop(res.ok ? 500 : res.status), message: body?.message ?? null }, remaining: queued.length };
    }

    // 3. Recorded steps leave the queue; a held-back step (and the rest) stays.
    const byId = new Map(queued.map((a) => [a.id, a]));
    const done = body.actions.filter((r) => byId.has(r.id)).map((r) => outcome(byId.get(r.id)!, r.result, r.reason, now()));
    await finishSteps(db, done);
    sent.push(...done);
    if (body.pending) {
      return { sent, stopped: { reason: body.pending.code, message: body.pending.message }, remaining: (await listQueued(db)).length };
    }
    if (stop) return { sent, stopped: stop, remaining: (await listQueued(db)).length };
    if (!done.length) return { sent, stopped: { reason: 'TRY_AGAIN', message: null }, remaining: queued.length };
  }
  return { sent, stopped: { reason: 'TRY_AGAIN', message: null }, remaining: (await listQueued(db)).length };
}

/**
 * Sign-out (review C-I2): first send what can be sent; steps still waiting (no signal) stay on the phone with their
 * photos and owner — gold that moved is never dropped — and the next person on this phone is blocked from field work
 * until the owner signs in and sends them. Everything else (snapshot, outcomes) goes. Never throws.
 */
export async function signOutOfflineData(opts: { open?: () => Promise<FieldDb>; fetch?: typeof fetch } = {}): Promise<void> {
  let db: FieldDb | null = null;
  try {
    db = await (opts.open ?? (() => openFieldDb()))();
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (!offline && (await listQueued(db)).length) await syncQueue(db, { fetch: opts.fetch });
    if ((await listQueued(db)).length) await clearAllButQueued(db);
    else await clearQueue(db);
  } catch {
    // Blocked or unavailable storage: nothing was stored.
  } finally {
    db?.close();
  }
}
