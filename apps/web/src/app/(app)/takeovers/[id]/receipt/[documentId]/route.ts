// Owner: Stage 5 track A. GET /takeovers/[id]/receipt/[documentId] — a receipt photo through Stage 2's getDocumentFile
// (permission takeover.view, the takeover's branch, the document is one of this takeover's receipts). Kept under the
// proxy (headers). 501 until A lands.
import { NextResponse } from 'next/server';

export function GET(): NextResponse {
  return NextResponse.json({ error: 'not implemented: s5-a (receipt file)' }, { status: 501 });
}
