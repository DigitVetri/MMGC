// Owner: Stage 4 track C. POST JSON: the runner's offline queue (syncOfflineActions), same-origin, session, idempotent per action id.
// Contract stub (path fixed by the contract): answers 501 until the track implements it with the route guards
// (isSameOrigin, authenticateRoute, isMultipart / JSON, readCappedBody, withIdempotency + idempotencyPayloadHash).
import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function POST() {
  return NextResponse.json({ ok: false, message: 'Not available yet.' }, { status: 501 });
}
