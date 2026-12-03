'use client';
// Owner: Stage 4 track C. The runner home (/field), phone-first. Every step the runner takes is saved on the phone first
// (IndexedDB queue: lot ids, weights, photos, the phone's time — no customer data) and sent in order when there is a
// signal; the server applies it, records a conflict (sent to the OH, never overwritten) or holds it back. Q9 (a): only
// the runner's own steps are queued — receiving gold handed over at a counter / locker, delivering to a locker, and
// checkpoints; a hand-over between two people opens the online hand-over screens.
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { formatGrams } from '@mmgc/domain';
import { Alert, Badge, Button, Card, CardBody, CardHeader, EmptyState, buttonClass } from '@mmgc/ui';
import { openFieldDb, type FieldDb, type QueuedAction, type SyncOutcome } from '@/lib/offline/db';
import {
  QueuePhotoError, enqueueStep, ensureOwner, listOutcomes, listQueued, loadSnapshot, saveSnapshot, type NewStep,
} from '@/lib/offline/queue';
import { syncQueue, type SyncReport } from '@/lib/offline/sync-client';
import { istTime, withQueue, type FieldSnapshot } from '../_lib/snapshot';
import { CheckpointForm, type CheckpointKind } from './checkpoint-form';
import { DeliverForm } from './deliver-form';
import { ReceiveForm, type ReceiveDraft } from './receive-form';
import { CollectForm, type CollectDraft } from './collect-form';

type View = { name: 'home' } | { name: 'receive'; handoverId: string } | { name: 'deliver'; lotId: string } | { name: 'checkpoint' } | { name: 'collect'; takeoverId: string };

/** Registers the field service worker and asks it to keep what this visit already loaded (first visit: before it ran). */
function registerWorker() {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  const firstVisit = !navigator.serviceWorker.controller;
  navigator.serviceWorker.register('/sw.js', { scope: '/' })
    .then(() => navigator.serviceWorker.ready)
    .then((reg) => {
      const built = performance.getEntriesByType('resource').map((e) => e.name).filter((u) => u.includes('/_next/static/'));
      reg.active?.postMessage({ type: 'KEEP', urls: firstVisit ? ['/field', ...built] : built });
    })
    .catch((e: unknown) => console.warn('[field] offline support is not available on this phone', e instanceof Error ? e.name : 'error'));
}

/** A server reason code or "REFUSED: …" / "INVALID: …" text → what the runner reads. */
function useReasonText() {
  const t = useTranslations('field.reasons');
  return (reason: string | null) => {
    if (!reason) return null;
    const m = /^(?:REFUSED|INVALID): (.*)$/s.exec(reason);
    if (m) return m[1]!;
    return t.has(reason as never) ? t(reason as never) : reason;
  };
}

export function FieldApp({ initial, hasDevice }: { initial: FieldSnapshot; hasDevice: boolean }) {
  const t = useTranslations('field');
  const router = useRouter();
  const reasonText = useReasonText();
  const dbRef = useRef<FieldDb | null>(null);
  const initialRef = useRef(initial);
  const syncingRef = useRef(false);
  const [storage, setStorage] = useState<'LOADING' | 'READY' | 'BLOCKED' | 'OTHER_PERSON'>('LOADING');
  const [snapshot, setSnapshot] = useState(initial);
  const [queued, setQueued] = useState<QueuedAction[]>([]);
  const [outcomes, setOutcomes] = useState<SyncOutcome[]>([]);
  const [online, setOnline] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stopped, setStopped] = useState<SyncReport['stopped']>(null);
  const [view, setView] = useState<View>({ name: 'home' });
  const [flash, setFlash] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [othersWaiting, setOthersWaiting] = useState(0);

  const reload = useCallback(async () => {
    const db = dbRef.current;
    if (!db) return;
    setQueued(await listQueued(db));
    setOutcomes(await listOutcomes(db));
  }, []);

  const send = useCallback(async () => {
    const db = dbRef.current;
    if (!db || syncingRef.current) return;
    if (!navigator.onLine) { setStopped({ reason: 'OFFLINE', message: null }); return; }
    syncingRef.current = true;
    setSyncing(true);
    try {
      const r = await syncQueue(db);
      setStopped(r.stopped);
      await reload();
      if (r.sent.length) router.refresh();
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }, [reload, router]);

  // Fresh server data (a reload or router.refresh after a send) replaces what the phone shows and keeps.
  useEffect(() => {
    if (initial === initialRef.current) return;
    initialRef.current = initial;
    setSnapshot(initial);
    if (dbRef.current) void saveSnapshot(dbRef.current, initial);
  }, [initial]);

  useEffect(() => {
    let alive = true;
    const first = initialRef.current;
    setOnline(navigator.onLine);
    void (async () => {
      try {
        const db = await openFieldDb();
        if (!alive) { db.close(); return; }
        dbRef.current = db;
        // Another person's unsent steps are on this phone: they are kept, and field work here waits for that person to
        // sign in and send them (review C-I2).
        const theirs = await ensureOwner(db, first.staffId);
        if (theirs > 0) {
          setOthersWaiting(theirs);
          setStorage('OTHER_PERSON');
          return;
        }
        const stored = await loadSnapshot<FieldSnapshot>(db);
        // Opened without a signal from a stored page: the phone's newer copy (kept after the last send) wins.
        if (stored && stored.staffId === first.staffId && stored.takenAt > first.takenAt) setSnapshot(stored);
        else await saveSnapshot(db, first);
        await reload();
        setStorage('READY');
        if (navigator.onLine) void send();
      } catch {
        if (alive) setStorage('BLOCKED');
      }
    })();
    const on = () => { setOnline(true); void send(); };
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    registerWorker();
    return () => {
      alive = false;
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
      dbRef.current?.close();
      dbRef.current = null;
    };
  }, [reload, send]);

  const enqueue = async (step: NewStep, message: string) => {
    const db = dbRef.current;
    if (!db) return;
    setBusy(true);
    setFormError(null);
    try {
      await enqueueStep(db, step);
      await reload();
      setView({ name: 'home' });
      setFlash(message);
      void send();
    } catch (e) {
      if (e instanceof QueuePhotoError) {
        setFormError(t(e.code === 'TOO_LARGE' ? 'receive.errors.photoTooLarge' : e.code === 'TYPE' ? 'receive.errors.photoType' : 'receive.errors.noPhoto'));
      } else {
        setFormError(t('status.storageBlocked'));
      }
    } finally {
      setBusy(false);
    }
  };

  const { carried, toReceive } = withQueue(snapshot, queued);
  // Stage 5: collections from other lenders; one already saved on the phone waits to be sent.
  const collecting = new Set(queued.filter((a) => a.kind === 'COLLECTION').map((a) => String(a.payload.takeoverId)));
  const toCollect = snapshot.collections ?? [];
  const canAct = hasDevice && storage === 'READY';
  const goHome = () => { setView({ name: 'home' }); setFormError(null); };

  if (view.name !== 'home') {
    const handover = view.name === 'receive' ? toReceive.find((h) => h.handoverId === view.handoverId) : undefined;
    const lot = view.name === 'deliver' ? carried.find((c) => c.lotId === view.lotId) : undefined;
    const collection = view.name === 'collect' ? toCollect.find((c) => c.takeoverId === view.takeoverId) : undefined;
    const title = handover ? t('receive.title', { lotNo: handover.lotNo }) : lot ? t('deliver.title', { lotNo: lot.lotNo })
      : collection ? t('collect.title', { ref: collection.ref }) : t('checkpoint.title');
    return (
      <Card>
        <CardHeader title={title} actions={<Button variant="ghost" onClick={goHome}>{t('back')}</Button>} />
        <CardBody className="space-y-4">
          {!online && <Alert tone="warn">{t('status.offlineHelp')}</Alert>}
          {formError && <Alert tone="danger">{formError}</Alert>}
          {view.name === 'receive' && handover && (
            <ReceiveForm
              handover={handover} rules={snapshot.rules} busy={busy}
              onSubmit={(d: ReceiveDraft) => void enqueue({
                kind: 'RECEIVE_HANDOVER', staffId: snapshot.staffId, payload: d.payload, label: `${handover.lotNo} · ${handover.ref}`,
                photos: d.photos.map((blob) => ({ blob, lotId: handover.lotId, scopeId: handover.handoverId })),
              }, t('receive.saved', { lotNo: handover.lotNo }))}
            />
          )}
          {view.name === 'deliver' && lot && (
            <DeliverForm
              lot={lot} lockers={snapshot.lockers} rules={snapshot.rules} online={online} busy={busy}
              onSubmit={(payload, where) => void enqueue({
                kind: 'START_HANDOVER', staffId: snapshot.staffId, payload, label: `${lot.lotNo} → ${where}`,
              }, t('deliver.saved', { lotNo: lot.lotNo }))}
            />
          )}
          {view.name === 'checkpoint' && (
            <CheckpointForm
              lotCount={carried.length} rules={snapshot.rules} busy={busy}
              onSubmit={(kind: CheckpointKind, geo) => void enqueue({
                kind: 'CHECKPOINT', staffId: snapshot.staffId, payload: { kind, lotIds: carried.map((c) => c.lotId), geo },
                label: `${t(`checkpoint.${kind}`)} · ${carried.map((c) => c.lotNo).join(', ')}`,
              }, t('checkpoint.saved'))}
            />
          )}
          {view.name === 'collect' && collection && (
            <CollectForm
              collection={collection} rules={snapshot.rules} busy={busy}
              onSubmit={(d: CollectDraft) => void enqueue({
                kind: 'COLLECTION', staffId: snapshot.staffId, payload: d.payload, label: collection.ref,
                photos: d.photos.map((blob) => ({ blob, lotId: d.lotId, scopeId: collection.takeoverId })),
              }, t('collect.saved', { ref: collection.ref }))}
            />
          )}
          {((view.name === 'receive' && !handover) || (view.name === 'deliver' && !lot) || (view.name === 'collect' && !collection)) && <Alert tone="warn">{t('outcomes.empty')}</Alert>}
        </CardBody>
      </Card>
    );
  }

  const stoppedText = stopped && queued.length
    ? (stopped.reason === 'WAITING_FOR_SETTING' || stopped.reason === 'REFUSED') && stopped.message ? stopped.message : t(`status.stopped.${stopped.reason}`)
    : null;
  return (
    <div className="space-y-4 pb-24">
      {!hasDevice && <Alert tone="danger">{t('noDevice')}</Alert>}
      {storage === 'BLOCKED' && (
        <Alert tone="warn">
          {t('status.storageBlocked')} <Link href="/custody" className="underline">{t('openCustody')}</Link>
        </Alert>
      )}
      {storage === 'OTHER_PERSON' && <Alert tone="danger">{t('status.previousWaiting', { count: othersWaiting })}</Alert>}
      {flash && <Alert tone="ok">{flash}</Alert>}

      <Card aria-labelledby="field-status">
        <CardBody className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <h2 id="field-status" className="sr-only">{t('status.label')}</h2>
            <p className="flex items-center gap-2 text-sm">
              <Badge tone={online ? 'ok' : 'warn'}>{online ? t('status.online') : t('status.offline')}</Badge>
              <span className="font-medium text-ink" data-testid="field-queued">{t('status.queued', { count: queued.length })}</span>
            </p>
            {!online && <p className="text-sm text-muted">{t('status.offlineHelp')}</p>}
            {stoppedText && <p className="text-sm text-warn-ink">{stoppedText}</p>}
            {queued.length === 0 && outcomes.length > 0 && online && <p className="text-sm text-muted">{t('status.allSent')}</p>}
            <p className="text-xs text-muted">{t('asOf', { time: istTime(snapshot.takenAt) })}</p>
          </div>
          {queued.length > 0 && (
            <Button variant="secondary" onClick={() => void send()} disabled={!online || syncing} aria-busy={syncing}>
              {syncing ? t('status.sending') : t('status.sendNow')}
            </Button>
          )}
        </CardBody>
      </Card>

      {!snapshot.rules.toleranceSet && <Alert tone="warn">{t('toleranceUnset')}</Alert>}

      <Card>
        <CardHeader title={t('toReceive.title')} />
        <CardBody className="space-y-3">
          {toReceive.length === 0 && <EmptyState title={t('toReceive.empty')} />}
          <ul className="space-y-3">
            {toReceive.map((h) => {
              const fromPerson = h.fromKind !== 'LOCATION';
              return (
                <li key={h.handoverId} className="space-y-2 rounded-lg border border-line p-3">
                  <p className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-semibold text-ink">{h.lotNo}</span>
                    <span className="text-xs text-muted">{h.ref}</span>
                  </p>
                  <p className="text-sm text-muted">
                    {fromPerson ? t('toReceive.fromPerson', { name: h.fromStaffName })
                      : t('toReceive.fromPlace', { place: `${h.fromLocationName ?? ''}${h.fromBranchName ? ` — ${h.fromBranchName}` : ''}` })}
                    {' · '}{t('toReceive.startedAt', { time: istTime(h.startedAt) })}
                  </p>
                  <p className="text-sm tabular-nums text-ink">{t('toReceive.reference', { gross: formatGrams(h.referenceGrossMg) })}</p>
                  {fromPerson ? (
                    <>
                      <p className="text-sm text-muted">{t('toReceive.needsSignal')}</p>
                      {online && (
                        <Link href={`/custody/handovers/${h.handoverId}`} className={buttonClass('secondary')} aria-label={t('toReceive.receiveOnlineLabel', { lotNo: h.lotNo })}>
                          {t('toReceive.receiveOnline')}
                        </Link>
                      )}
                    </>
                  ) : (
                    <Button
                      className="w-full sm:w-auto" disabled={!canAct} aria-label={t('toReceive.receiveLabel', { lotNo: h.lotNo })}
                      onClick={() => { setFlash(null); setView({ name: 'receive', handoverId: h.handoverId }); }}
                    >
                      {t('toReceive.receive')}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </CardBody>
      </Card>

      {toCollect.length > 0 && (
        <Card>
          <CardHeader title={t('collect.listTitle')} />
          <CardBody>
            <ul className="space-y-3">
              {toCollect.map((c) => (
                <li key={c.takeoverId} className="space-y-2 rounded-lg border border-line p-3">
                  <p className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-semibold text-ink">{c.lenders.map((l) => l.name).join(', ')}</span>
                    <span className="text-xs text-muted">{c.ref}</span>
                  </p>
                  <p className="text-sm text-muted">{c.lenders.map((l) => [l.branchName, l.town].filter(Boolean).join(', ')).filter(Boolean).join(' · ')}</p>
                  {c.expectedGrossMg > 0 && <p className="text-sm tabular-nums text-ink">{t('collect.expected', { gross: formatGrams(c.expectedGrossMg) })}</p>}
                  {collecting.has(c.takeoverId) ? <p className="text-sm text-warn-ink">{t('collect.queued')}</p> : (
                    <Button
                      className="w-full sm:w-auto" disabled={!canAct} aria-label={t('collect.startLabel', { ref: c.ref })}
                      onClick={() => { setFlash(null); setView({ name: 'collect', takeoverId: c.takeoverId }); }}
                    >
                      {t('collect.start')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
      )}

      <Card>
        <CardHeader title={t('carried.title')} />
        <CardBody className="space-y-3">
          {carried.length === 0 && <EmptyState title={t('carried.empty')} />}
          <ul className="space-y-3">
            {carried.map((c) => (
              <li key={c.lotId} className="space-y-2 rounded-lg border border-line p-3">
                <p className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-ink">{c.lotNo}</span>
                  {c.frozen && <Badge tone="danger">{t('carried.frozen')}</Badge>}
                </p>
                <p className="text-sm tabular-nums text-ink">{t('carried.reference', { gross: formatGrams(c.referenceGrossMg), net: formatGrams(c.referenceNetMg) })}</p>
                {c.since && <p className="text-sm text-muted">{t('carried.since', { time: istTime(c.since) })}</p>}
                {c.frozen && <p className="text-sm text-danger">{t('carried.frozenHelp')}</p>}
                {c.receiptQueued && <p className="text-sm text-warn-ink">{t('carried.receiptQueued')}</p>}
                {c.deliveryQueued && <p className="text-sm text-warn-ink">{t('carried.deliveryQueued')}</p>}
                {c.pendingHandoverRef && <p className="text-sm text-muted">{t('carried.deliveryWaiting', { ref: c.pendingHandoverRef })}</p>}
                {!c.frozen && !c.deliveryQueued && !c.pendingHandoverRef && (
                  <Button
                    variant="secondary" className="w-full sm:w-auto" disabled={!canAct} aria-label={t('carried.deliverLabel', { lotNo: c.lotNo })}
                    onClick={() => { setFlash(null); setView({ name: 'deliver', lotId: c.lotId }); }}
                  >
                    {t('carried.deliver')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title={t('outcomes.title')} />
        <CardBody>
          {outcomes.length === 0 ? <p className="text-sm text-muted">{t('outcomes.empty')}</p> : (
            <ul className="space-y-2" data-testid="field-outcomes">
              {outcomes.map((o) => (
                <li key={o.id} className="text-sm">
                  <span className="flex flex-wrap items-center gap-2">
                    <Badge tone={o.result === 'APPLIED' ? 'ok' : 'danger'}>{t(`outcomes.${o.result}`)}</Badge>
                    <span className="text-ink">{t(`outcomes.kind.${o.kind}`)} · {o.label}</span>
                  </span>
                  {o.result !== 'APPLIED' && reasonText(o.reason) && <span className="mt-1 block text-muted">{reasonText(o.reason)}</span>}
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>

      {/* The main action, within thumb reach on a phone. */}
      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-surface px-4 py-3 sm:static sm:border-0 sm:bg-transparent sm:p-0">
        {carried.length > 0 ? (
          <Button className="w-full sm:w-auto" disabled={!canAct} onClick={() => { setFlash(null); setView({ name: 'checkpoint' }); }}>
            {t('checkpoint.title')}
          </Button>
        ) : <p className="text-center text-sm text-muted sm:text-left">{t('checkpoint.nothing')}</p>}
      </div>
    </div>
  );
}
