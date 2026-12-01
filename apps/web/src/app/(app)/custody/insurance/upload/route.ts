// Owner: Stage 4 track D. POST multipart: an insurance policy document (uploadPolicyFile).
// Contract stub (path fixed by the contract; excluded from the proxy matcher with a path boundary): answers 501 until the track implements it with the route guards
// (isSameOrigin, authenticateRoute, isMultipart / JSON, readCappedBody, withIdempotency + idempotencyPayloadHash).
import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function POST() {
  return NextResponse.json({ ok: false, message: 'Not available yet.' }, { status: 501 });
}
