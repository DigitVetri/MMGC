// Stage 11 · A: Razorpay's webhook. No session: the body's HMAC signature (RAZORPAY_WEBHOOK_SECRET) is the check. A bad
// signature is stored REJECTED and answered 400; a signed event is stored once (replay = no-op) and answered 200 fast.
import { NextResponse } from 'next/server';
import { receiveRazorpayWebhook } from '@mmgc/lending';
import { getDb } from '@/server/db';
import { readCappedBody } from '@/server/route-guards';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  const bytes = await readCappedBody(req.body, 1024 * 1024);
  if (!bytes) return NextResponse.json({ ok: false }, { status: 413 });
  const r = await receiveRazorpayWebhook(getDb(), {
    rawBody: new TextDecoder().decode(bytes), signature: req.headers.get('x-razorpay-signature'), eventId: req.headers.get('x-razorpay-event-id'),
  });
  return NextResponse.json({ ok: r.accepted }, { status: r.accepted ? 200 : 400 });
}
