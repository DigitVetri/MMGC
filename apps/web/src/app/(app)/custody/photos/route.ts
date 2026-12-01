// Owner: Stage 4 track A. POST multipart: one custody photo of a lot (uploadCustodyPhoto; key custodyPhotoS3Key).
// Contract stub (path fixed by the contract; excluded from the proxy matcher with a path boundary): answers 501 until the track implements it with the route guards
// (isSameOrigin, authenticateRoute, isMultipart / JSON, readCappedBody, withIdempotency + idempotencyPayloadHash).
import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function POST() {
  return NextResponse.json({ ok: false, message: 'Not available yet.' }, { status: 501 });
}
