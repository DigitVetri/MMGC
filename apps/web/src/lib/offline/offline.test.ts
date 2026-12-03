// Track C: the runner's offline queue and its sync client, on fake-indexeddb with a scripted server (no network).
import 'fake-indexeddb/auto';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openFieldDb, type FieldDb } from './db';
import {
  OUTCOMES_KEPT, PHOTO_MAX_BYTES, QueuePhotoError, clearOfflineData, countQueued, enqueueStep, ensureOwner, finishSteps, listOutcomes, listQueued,
  loadSnapshot, photosOf, saveSnapshot,
} from './queue';
import { PHOTO_URL, SYNC_BATCH_MAX, SYNC_URL, photoIdempotencyKey, signOutOfflineData, syncQueue } from './sync-client';

const RUNNER = randomUUID();
const LOT = randomUUID();
const HO = randomUUID();
const jpeg = (bytes = 10) => new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' });

let db: FieldDb;
let name: string;
beforeEach(async () => {
  name = `field-test-${randomUUID()}`;
  db = await openFieldDb(name);
});
afterEach(() => db.close());

const checkpoint = (n = 0) => enqueueStep(db, {
  kind: 'CHECKPOINT', staffId: RUNNER, label: 'LOT000001', now: new Date(Date.UTC(2026, 11, 2, 5, n)),
  payload: { kind: 'PING', lotIds: [LOT], geo: { status: 'OK', lat: 13, lng: 80, accuracyM: 10 } },
});
const receipt = () => enqueueStep(db, {
  kind: 'RECEIVE_HANDOVER', staffId: RUNNER, label: 'LOT000001 · HO000001',
  payload: { handoverId: HO, weighedGrossGrams: '10.250', geo: { status: 'OK', lat: 13, lng: 80, accuracyM: 10 } },
  photos: [{ blob: jpeg(), lotId: LOT, scopeId: HO }],
});

/** A scripted server: answers each request in turn and records what was sent. */
function server(...answers: (Response | Error | ((req: { url: string; init: RequestInit }) => Response))[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const req = { url: String(url), init: init ?? {} };
    calls.push(req);
    const next = answers.shift();
    if (!next) throw new Error('unexpected request');
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next(req) : next;
  });
  return { fetch: f as unknown as typeof fetch, calls };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
/** The sync endpoint's answer: every step sent recorded with `result`. */
const recordAll = (result = 'APPLIED', reason: string | null = null) => (req: { init: RequestInit }) => {
  const { actions } = JSON.parse(String(req.init.body)) as { actions: { id: string; kind: string }[] };
  return json({ ok: true, actions: actions.map((a) => ({ id: a.id, kind: a.kind, result, reason, replayed: false })), pending: null });
};

describe('the queue (IndexedDB)', () => {
  it('keeps steps in the order done, with the phone\'s time, the staff id and the photos; nothing about the customer', async () => {
    const a = await checkpoint(1);
    const b = await receipt();
    const c = await checkpoint(0); // an earlier phone clock does not reorder: the order is the order done
    expect((await listQueued(db)).map((x) => x.id)).toEqual([a.id, b.id, c.id]);
    expect(a).toMatchObject({ staffId: RUNNER, deviceRecordedAt: '2026-12-02T05:01:00.000Z' });
    const photos = await photosOf(db, b.id);
    expect(photos).toHaveLength(1);
    expect(photos[0]).toMatchObject({ lotId: LOT, scopeId: HO, mime: 'image/jpeg', key: null });
    expect(Object.keys(b.payload).sort()).toEqual(['geo', 'handoverId', 'weighedGrossGrams']);
  });

  it('refuses a receipt without a photo, a photo over 10 MB or of another type — before anything is stored', async () => {
    await expect(enqueueStep(db, { kind: 'RECEIVE_HANDOVER', staffId: RUNNER, label: 'x', payload: {} })).rejects.toMatchObject({ code: 'NONE' });
    await expect(enqueueStep(db, {
      kind: 'RECEIVE_HANDOVER', staffId: RUNNER, label: 'x', payload: {}, photos: [{ blob: jpeg(PHOTO_MAX_BYTES + 1), lotId: LOT, scopeId: HO }],
    })).rejects.toBeInstanceOf(QueuePhotoError);
    await expect(enqueueStep(db, {
      kind: 'RECEIVE_HANDOVER', staffId: RUNNER, label: 'x', payload: {}, photos: [{ blob: new Blob(['<svg/>'], { type: 'image/svg+xml' }), lotId: LOT, scopeId: HO }],
    })).rejects.toMatchObject({ code: 'TYPE' });
    expect(await countQueued(db)).toBe(0);
  });

  it('finished steps leave with their photos; the last outcomes are kept (newest first, at most 20)', async () => {
    const b = await receipt();
    await finishSteps(db, [{ id: b.id, kind: b.kind, label: b.label, result: 'APPLIED', reason: null, at: new Date().toISOString() }]);
    expect(await countQueued(db)).toBe(0);
    expect(await photosOf(db, b.id)).toEqual([]);
    for (let i = 0; i < OUTCOMES_KEPT + 3; i++) {
      await finishSteps(db, [{ id: `x${i}`, kind: 'CHECKPOINT', label: `L${i}`, result: 'APPLIED', reason: null, at: '' }]);
    }
    const kept = await listOutcomes(db);
    expect(kept).toHaveLength(OUTCOMES_KEPT);
    expect(kept[0]!.label).toBe(`L${OUTCOMES_KEPT + 2}`);
  });

  it('belongs to the signed-in person: another staff member signing in here never removes the previous person\'s unsent steps (review C-I2) — the phone stays theirs until they send them', async () => {
    expect(await ensureOwner(db, RUNNER)).toBe(0);
    await checkpoint();
    await saveSnapshot(db, { lots: ['LOT000001'] });
    expect(await ensureOwner(db, RUNNER)).toBe(0);
    expect(await countQueued(db)).toBe(1);
    const other = randomUUID();
    // Another person: the previous runner's step is kept (and counted, so the app blocks field work on this phone).
    expect(await ensureOwner(db, other)).toBe(1);
    expect(await countQueued(db)).toBe(1);
    expect((await listQueued(db))[0]!.staffId).toBe(RUNNER);
    // Once the previous runner has sent everything, the next person takes the phone over: their old snapshot goes.
    await finishSteps(db, [{ id: (await listQueued(db))[0]!.id, kind: 'CHECKPOINT', label: 'x', result: 'APPLIED', reason: null, at: new Date().toISOString() }]);
    expect(await ensureOwner(db, other)).toBe(0);
    expect(await loadSnapshot(db)).toBeNull();
    expect(await ensureOwner(db, other)).toBe(0);
  });

  it('sign-out sends what it can first; unsent gold steps stay on the phone for their owner (never dropped), everything else goes', async () => {
    await ensureOwner(db, RUNNER);
    const a = await checkpoint();
    await saveSnapshot(db, { any: 1 });
    // No signal at sign-out: the step stays, the snapshot and outcomes go.
    await signOutOfflineData({ open: () => openFieldDb(name), fetch: (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch });
    expect((await listQueued(db)).map((x) => x.id)).toEqual([a.id]);
    expect(await loadSnapshot(db)).toBeNull();
    // With a signal: sent, then everything is cleared.
    await signOutOfflineData({ open: () => openFieldDb(name), fetch: server(recordAll()).fetch });
    expect(await countQueued(db)).toBe(0);
    expect(await listOutcomes(db)).toEqual([]);
    await expect(signOutOfflineData({ open: () => Promise.reject(new Error('blocked')) })).resolves.toBeUndefined();
  });

  it('sign-out clears everything (steps, photos, snapshot, outcomes, owner); blocked storage is not an error', async () => {
    await ensureOwner(db, RUNNER);
    const b = await receipt();
    await saveSnapshot(db, { any: 1 });
    await clearOfflineData(() => openFieldDb(name));
    expect(await countQueued(db)).toBe(0);
    expect(await photosOf(db, b.id)).toEqual([]);
    expect(await loadSnapshot(db)).toBeNull();
    expect(await listOutcomes(db)).toEqual([]);
    await expect(clearOfflineData(() => Promise.reject(new Error('blocked')))).resolves.toBeUndefined();
  });
});

describe('sending the queue (sync client)', () => {
  it('photos first (multipart, the photo\'s own idempotency key), then the steps in order with the stored keys; sent steps leave', async () => {
    const r = await receipt();
    const c = await checkpoint();
    const [photo] = await photosOf(db, r.id);
    const s = server(json({ ok: true, key: 'vault/gold-lots/x/custody/y/z.jpg' }), recordAll());
    const report = await syncQueue(db, { fetch: s.fetch });
    expect(s.calls.map((x) => x.url)).toEqual([PHOTO_URL, SYNC_URL]);
    const fd = s.calls[0]!.init.body as FormData;
    expect([fd.get('lotId'), fd.get('scopeId'), fd.get('idempotencyKey')]).toEqual([LOT, HO, photoIdempotencyKey(photo!)]);
    expect((fd.get('file') as File).type).toBe('image/jpeg');
    const sentBody = JSON.parse(String(s.calls[1]!.init.body)) as { actions: { id: string; staffId: string; payload: { photoKeys?: string[] } }[] };
    expect(sentBody.actions.map((a) => a.id)).toEqual([r.id, c.id]);
    expect(sentBody.actions[0]!.payload.photoKeys).toEqual(['vault/gold-lots/x/custody/y/z.jpg']);
    expect(sentBody.actions.every((a) => a.staffId === RUNNER)).toBe(true);
    expect(report).toMatchObject({ stopped: null, remaining: 0 });
    expect(report.sent.map((o) => o.result)).toEqual(['APPLIED', 'APPLIED']);
  });

  it('no signal: nothing is lost — every step stays; a photo stored before the signal dropped is not sent again', async () => {
    const r = await receipt();
    await checkpoint();
    const off = await syncQueue(db, { fetch: server(new TypeError('Failed to fetch')).fetch });
    expect(off).toMatchObject({ stopped: { reason: 'OFFLINE' }, remaining: 2, sent: [] });
    // The photo goes up, then the signal drops before the steps.
    const s1 = server(json({ ok: true, key: 'k1' }), new TypeError('Failed to fetch'));
    expect((await syncQueue(db, { fetch: s1.fetch })).stopped?.reason).toBe('OFFLINE');
    expect((await photosOf(db, r.id))[0]!.key).toBe('k1');
    const s2 = server(recordAll());
    await syncQueue(db, { fetch: s2.fetch });
    expect(s2.calls.map((x) => x.url)).toEqual([SYNC_URL]);
    expect(await countQueued(db)).toBe(0);
  });

  it('a conflict or a rejection is recorded by the server (sent to the OH): the step leaves the queue with its reason', async () => {
    await checkpoint();
    const report = await syncQueue(db, { fetch: server(recordAll('CONFLICT', 'LOT_NOT_HELD')).fetch });
    expect(report.sent).toMatchObject([{ result: 'CONFLICT', reason: 'LOT_NOT_HELD' }]);
    expect(await countQueued(db)).toBe(0);
    expect((await listOutcomes(db))[0]).toMatchObject({ result: 'CONFLICT', reason: 'LOT_NOT_HELD' });
  });

  it('a step the server holds back (a setting not set yet) stays, with every later step; the earlier ones leave', async () => {
    const a = await checkpoint(0);
    const b = await checkpoint(1);
    const c = await checkpoint(2);
    const s = server(json({
      ok: true, actions: [{ id: a.id, kind: 'CHECKPOINT', result: 'APPLIED', reason: null, replayed: false }],
      pending: { id: b.id, code: 'WAITING_FOR_SETTING', message: 'An MD must set …' },
    }));
    const report = await syncQueue(db, { fetch: s.fetch });
    expect(report.stopped).toEqual({ reason: 'WAITING_FOR_SETTING', message: 'An MD must set …' });
    expect((await listQueued(db)).map((x) => x.id)).toEqual([b.id, c.id]);
  });

  it('a sign-in that ended (401), a refusal (403) or a server error (501 / 500) keeps every step queued', async () => {
    await checkpoint();
    expect((await syncQueue(db, { fetch: server(json({ ok: false, message: 'Sign in' }, 401)).fetch })).stopped?.reason).toBe('SIGNED_OUT');
    expect((await syncQueue(db, { fetch: server(json({ ok: false, message: 'Another person' }, 403)).fetch })).stopped)
      .toEqual({ reason: 'REFUSED', message: 'Another person' });
    expect((await syncQueue(db, { fetch: server(json({ ok: false, message: 'Not available yet.' }, 501)).fetch })).stopped?.reason).toBe('TRY_AGAIN');
    expect((await syncQueue(db, { fetch: server(new Response('<html>', { status: 500 })).fetch })).stopped?.reason).toBe('TRY_AGAIN');
    expect(await countQueued(db)).toBe(1);
  });

  it('a photo upload that fails for now (5xx) stops before that step; the steps before it are still sent', async () => {
    const a = await checkpoint();
    const r = await receipt();
    const s = server(json({ ok: false }, 503), recordAll());
    const report = await syncQueue(db, { fetch: s.fetch });
    expect(s.calls.map((x) => x.url)).toEqual([PHOTO_URL, SYNC_URL]);
    expect(JSON.parse(String(s.calls[1]!.init.body)).actions.map((x: { id: string }) => x.id)).toEqual([a.id]);
    expect(report.stopped?.reason).toBe('TRY_AGAIN');
    expect((await listQueued(db)).map((x) => x.id)).toEqual([r.id]);
  });

  it('a photo the server refuses for good (404 / 409: the hand-over is no longer open) never drops the receipt: the step still goes to the server, flagged, without photos, and the server records it (review C1)', async () => {
    const r = await receipt();
    const c = await checkpoint();
    const s = server(json({ ok: false, message: 'Hand-over HO000001 is no longer waiting.' }, 409), (req) => {
      const sent = JSON.parse(String(req.init.body)) as { actions: { id: string; kind: string; photosRefused?: boolean; payload: { photoKeys?: string[] } }[] };
      return json({ ok: true, actions: sent.actions.map((x) => ({ id: x.id, kind: x.kind, result: x.photosRefused ? 'CONFLICT' : 'APPLIED', reason: x.photosRefused ? 'HANDOVER_CANCELLED' : null, replayed: false })), pending: null });
    });
    const report = await syncQueue(db, { fetch: s.fetch });
    expect(s.calls.map((x) => x.url)).toEqual([PHOTO_URL, SYNC_URL]);
    const body = JSON.parse(String(s.calls[1]!.init.body)) as { actions: { id: string; photosRefused?: boolean; payload: { photoKeys?: string[] } }[] };
    expect(body.actions.map((x) => x.id)).toEqual([r.id, c.id]);
    expect(body.actions[0]).toMatchObject({ photosRefused: true, payload: { photoKeys: [] } });
    expect(body.actions[1]!.photosRefused).toBeUndefined();
    expect(report.sent.map((o) => [o.id, o.result, o.reason])).toEqual([[r.id, 'CONFLICT', 'HANDOVER_CANCELLED'], [c.id, 'APPLIED', null]]);
    expect(await countQueued(db)).toBe(0);
  });

  it('final review I2: two sends at once on one phone (the field screen and sign-out) take turns: the photo goes up once and the receipt is sent once', async () => {
    const r = await receipt();
    const s = server(json({ ok: true, key: 'vault/gold-lots/l/custody/h/p.jpg' }), recordAll());
    const [a, b] = await Promise.all([syncQueue(db, { fetch: s.fetch }), syncQueue(db, { fetch: s.fetch })]);
    expect(s.calls.map((x) => x.url)).toEqual([PHOTO_URL, SYNC_URL]);
    expect([...a.sent, ...b.sent].map((o) => [o.id, o.result])).toEqual([[r.id, 'APPLIED']]);
    expect(await countQueued(db)).toBe(0);
  });

  it('final review I2: a photo still being saved by another send (503) is tried again later, never sent as a refused photo', async () => {
    const r = await receipt();
    const s = server(json({ ok: false, message: 'This is still being saved.' }, 503));
    const report = await syncQueue(db, { fetch: s.fetch });
    expect(s.calls.map((x) => x.url)).toEqual([PHOTO_URL]);
    expect(report.stopped?.reason).toBe('TRY_AGAIN');
    expect((await listQueued(db)).map((x) => x.id)).toEqual([r.id]);
  });

  it('sends at most 50 steps per call and keeps going until the queue is empty', async () => {
    for (let i = 0; i < SYNC_BATCH_MAX + 2; i++) await checkpoint(i % 60);
    const s = server(recordAll(), recordAll());
    const report = await syncQueue(db, { fetch: s.fetch });
    const sizes = s.calls.map((c) => (JSON.parse(String(c.init.body)) as { actions: unknown[] }).actions.length);
    expect(sizes).toEqual([SYNC_BATCH_MAX, 2]);
    expect(report).toMatchObject({ stopped: null, remaining: 0 });
  });

  it('an empty queue sends nothing', async () => {
    const s = server();
    expect(await syncQueue(db, { fetch: s.fetch })).toEqual({ sent: [], stopped: null, remaining: 0 });
    expect(s.calls).toEqual([]);
  });
});
