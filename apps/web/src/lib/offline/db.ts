// Owner: Stage 4 track C. The runner's phone store (IndexedDB through `idb`): the queued field steps (Q9 (a): the
// runner's own steps only), their photos, and what the /field screen needs to work without a signal.
//
// What is kept here (plan §4 C "device data"): lot ids and numbers, weights, hand-over references, photo blobs of the
// whole lot, counter / locker names, colleagues' names, the phone's times and the owner's staff id. NEVER customer
// data (no customer name, CID, mobile, loan) — the server's field snapshot holds none, and the queue stores only what the
// sync batch sends. Everything is removed at sign-out (clearOfflineData) and when another staff member signs in here.
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

export const OFFLINE_DB_NAME = 'mmgc-field';
export const OFFLINE_DB_VERSION = 1;

/** One queued step, in the order the runner did it (`seq`, given by IndexedDB). */
export interface QueuedAction {
  seq?: number;
  /** The client action id (uuid): the server's idempotency key and custody_offline_actions primary key. */
  id: string;
  kind: 'START_HANDOVER' | 'RECEIVE_HANDOVER' | 'CHECKPOINT' | 'COLLECTION';
  /** The staff member who did it on this phone (the server refuses a step of anyone but the signed-in person). */
  staffId: string;
  /** The phone's clock when it was done (ISO with offset). The server's time is authoritative; the gap is noted. */
  deviceRecordedAt: string;
  /** The step's input as the server's schema expects it, except the photo keys (filled in after upload). */
  payload: Record<string, unknown>;
  /** Shown on the phone: the lot numbers (and hand-over reference) the step is about. */
  label: string;
}

/** A photo taken for a queued step (the receiver's photos of the whole lot): uploaded first, then its key is sent. */
export interface QueuedPhoto {
  id: string;
  actionId: string;
  lotId: string;
  /** The hand-over the photo belongs to (custodyPhotoS3Key scope). */
  scopeId: string;
  mime: string;
  blob: Blob;
  /** Set once /custody/photos stored it. */
  key: string | null;
}

/** What happened to a step that left the queue (shown on the phone; the last ones only). */
export interface SyncOutcome {
  id: string;
  kind: QueuedAction['kind'];
  label: string;
  result: 'APPLIED' | 'CONFLICT' | 'REJECTED' | 'NOT_SENT';
  reason: string | null;
  at: string;
}

export interface FieldDbSchema extends DBSchema {
  actions: { key: number; value: QueuedAction; indexes: { byId: string } };
  photos: { key: string; value: QueuedPhoto; indexes: { byAction: string } };
  meta: { key: string; value: unknown };
}

export type FieldDb = IDBPDatabase<FieldDbSchema>;

/** Opens (and on first use creates) the store. Tests run it on fake-indexeddb (a fresh name per test). */
export function openFieldDb(name: string = OFFLINE_DB_NAME): Promise<FieldDb> {
  return openDB<FieldDbSchema>(name, OFFLINE_DB_VERSION, {
    upgrade(db) {
      const actions = db.createObjectStore('actions', { keyPath: 'seq', autoIncrement: true });
      actions.createIndex('byId', 'id', { unique: true });
      const photos = db.createObjectStore('photos', { keyPath: 'id' });
      photos.createIndex('byAction', 'actionId');
      db.createObjectStore('meta');
    },
  });
}

export const META = {
  /** The staff id whose steps and snapshot are on this phone. */
  owner: 'owner',
  /** The last field snapshot from the server (JSON; what /field shows without a signal). */
  snapshot: 'snapshot',
  /** The last outcomes (newest first). */
  outcomes: 'outcomes',
} as const;
