// Owner: Stage 5 track A. POST /takeovers/receipts — a lender receipt photo (multipart; up to the documents cap). Excluded
// from the proxy matcher with a path boundary (`takeovers/receipts(?:/|$)`) so the body is not truncated (3b review
// minor 3); the route itself must set the security headers, check the session, permission takeover.raise, the
// takeover's branch and DRAFT status, sniff the type, strip metadata, write S3 before the transaction and call
// uploadReceipt (withIdempotency). 501 until A lands.
import { NextResponse } from 'next/server';

export function POST(): NextResponse {
  return NextResponse.json({ error: 'not implemented: s5-a (receipt upload)' }, { status: 501 });
}
