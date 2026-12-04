// Stage 11 · C: Meta's WhatsApp webhook. GET answers Meta's subscription check (WHATSAPP_VERIFY_TOKEN); POST must carry
// X-Hub-Signature-256 (WHATSAPP_APP_SECRET). Statuses move messages forward; inbound messages are track D.
import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { receiveWhatsappWebhook } from '@mmgc/collection';
import { getDb } from '@/server/db';
import { readCappedBody } from '@/server/route-guards';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const u = new URL(req.url);
  const want = process.env.WHATSAPP_VERIFY_TOKEN ?? '';
  const got = u.searchParams.get('hub.verify_token') ?? '';
  const ok = u.searchParams.get('hub.mode') === 'subscribe' && want.length > 0 && got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want));
  return ok ? new NextResponse(u.searchParams.get('hub.challenge') ?? '', { status: 200, headers: { 'content-type': 'text/plain' } }) : new NextResponse('', { status: 403 });
}

export async function POST(req: Request) {
  const bytes = await readCappedBody(req.body, 1024 * 1024);
  if (!bytes) return NextResponse.json({ ok: false }, { status: 413 });
  const r = await receiveWhatsappWebhook(getDb(), { rawBody: new TextDecoder().decode(bytes), signature: req.headers.get('x-hub-signature-256') });
  return NextResponse.json({ ok: r.accepted }, { status: r.accepted ? 200 : 401 });
}
