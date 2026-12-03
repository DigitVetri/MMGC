// Owner: Stage 4 track C. POST JSON: the runner's queued field steps (syncOfflineActions → syncFieldActions), in the
// order the phone recorded them. Same-origin (the CSRF rule of server actions), a signed-in session with no pending
// step, custody.view (the service then requires a field runner, the session's own steps and its server-made device
// id), JSON only, the body counted while read. Idempotent per step: each step runs under withIdempotency keyed by its
// action id (and custody_offline_actions' primary key), so a resend returns the stored outcome and changes nothing.
import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getTranslations } from 'next-intl/server';
import { syncFieldActions } from '@mmgc/custody';
// Registers Stage 5's queued-collection recorder (the COLLECTION step).
import '@mmgc/takeovers';
import { DomainError, ValidationError, errorSummary } from '@mmgc/platform';
import { getDb } from '@/server/db';
import { authenticateRoute } from '@/server/documents';
import { isSameOrigin, readCappedText } from '@/server/route-guards';

export const dynamic = 'force-dynamic';

/** 50 steps (syncBatchSchema) of ids, weights, photo keys and times — far below this; anything bigger is not a phone's queue. */
const SYNC_BODY_CAP = 256 * 1024;

const isJson = (contentType: string | null) => /^application\/json(?:\s*;|$)/i.test(contentType ?? '');

export async function POST(req: Request) {
  const t = await getTranslations({ locale: 'en', namespace: 'field.sync' });
  const reply = (status: number, body: Record<string, unknown>) =>
    NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } });
  const fail = (status: number, message: string) => reply(status, { ok: false, message });
  if (!isSameOrigin(req)) return fail(403, t('failed'));
  const auth = await authenticateRoute('custody.view');
  if (!auth.ok) return fail(auth.status, auth.message);
  const { actor } = auth.user;
  if (!isJson(req.headers.get('content-type'))) return fail(415, t('failed'));
  if (Number(req.headers.get('content-length') ?? '0') > SYNC_BODY_CAP) return fail(413, t('tooLarge'));
  try {
    const text = await readCappedText(req.body, SYNC_BODY_CAP);
    if (text === null) return fail(413, t('tooLarge'));
    let batch: unknown;
    try {
      batch = JSON.parse(text);
    } catch {
      throw new ValidationError(t('failed'));
    }
    const r = await syncFieldActions(getDb(), actor, batch);
    return reply(200, { ok: true, actions: r.actions, pending: r.pending });
  } catch (e) {
    if (e instanceof ValidationError) return fail(400, e.message);
    if (e instanceof DomainError) return fail(e.code === 'FORBIDDEN' ? 403 : e.code === 'NOT_FOUND' ? 404 : 409, e.message);
    const ref = randomBytes(4).toString('hex').toUpperCase();
    console.error('[custody] sync failed', { ref, error: errorSummary(e) });
    return fail(500, t('failedRef', { ref }));
  }
}
