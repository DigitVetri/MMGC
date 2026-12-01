// Owner: Stage 4 track D. GET: the gold position as .xlsx (exportPosition; branch and date only in the query, no personal data).
// Contract stub (path fixed by the contract): answers 501 until the track implements it with the route guards
// (isSameOrigin, authenticateRoute, isMultipart / JSON, readCappedBody, withIdempotency + idempotencyPayloadHash).
import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json({ ok: false, message: 'Not available yet.' }, { status: 501 });
}
