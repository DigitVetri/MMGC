import 'server-only';
// Owner: T3. Server helpers for the documents routes: S3 client, route-handler auth, short-lived file links.
import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { isInvalidTextRepresentation } from '@mmgc/db';
import {
  ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError, actorFromSession, can, ensureBucket, filesBucket, s3FromEnv,
  type Actor, type Permission,
} from '@mmgc/platform';
import { getTranslations } from 'next-intl/server';
import { env } from './env';
import { getRequestInfo } from './request';
import { getCurrentUser, type CurrentUser } from './session';

type S3Client = ReturnType<typeof s3FromEnv>;
const g = globalThis as unknown as { __mmgcFilesS3?: Promise<S3Client> };

/** One S3 client per server process; the files bucket is created on first use (local SeaweedFS; pre-provisioned on AWS). */
export function getFilesS3(): Promise<S3Client> {
  g.__mmgcFilesS3 ??= (async () => {
    const s3 = s3FromEnv();
    await ensureBucket(s3, filesBucket());
    return s3;
  })().catch((e: unknown) => {
    g.__mmgcFilesS3 = undefined;
    throw e;
  });
  return g.__mmgcFilesS3;
}

/** Messages for route handlers (no request locale there): the app's one locale, explicitly. */
export const routeTranslations = (namespace: 'common' | 'documents') => getTranslations({ locale: 'en', namespace });

export type RouteAuth = { ok: true; user: CurrentUser } | { ok: false; status: 401 | 403; message: string };

/**
 * Route-handler version of requireUser: no redirects (JSON / file responses). A signed-in user with a pending
 * sign-in step (2-step, starter PIN, 2-step setup) is refused like a signed-out one.
 */
export async function authenticateRoute(permission: Permission): Promise<RouteAuth> {
  const user = await getCurrentUser();
  const t = await routeTranslations('documents');
  if (!user) return { ok: false, status: 401, message: t('errors.sessionEnded') };
  const pending = (user.staff.totpEnabled && !user.mfaVerified) || user.staff.pinIsStarter || (user.mfaRequired && !user.staff.totpEnabled);
  if (pending) return { ok: false, status: 401, message: t('errors.sessionEnded') };
  if (!can(user.roles, permission)) return { ok: false, status: 403, message: new ForbiddenError().message };
  const { ip } = await getRequestInfo();
  const actor: Actor = actorFromSession(user, ip);
  return { ok: true, user: { ...user, actor } };
}

/** Same-origin check for state-changing POSTs to route handlers (server actions get this from Next.js). */
export function isSameOrigin(req: Request): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return false;
  const allowed = new Set([new URL(req.url).origin]);
  if (process.env.APP_ORIGIN) allowed.add(new URL(process.env.APP_ORIGIN).origin);
  return allowed.has(origin);
}

/** File links live this long; after that the documents view must be reloaded (no long-lived or shareable URLs). */
export const DOCUMENT_LINK_TTL_MS = 15 * 60 * 1000;

function linkKey(): Buffer {
  const master = Buffer.from(env('APP_ENCRYPTION_KEY'), 'base64');
  return Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), 'mmgc-document-link-v1', 32));
}

const mac = (documentId: string, staffId: string, exp: number) =>
  createHmac('sha256', linkKey()).update(`${documentId}:${staffId}:${exp}`).digest('base64url');

/** Token for /api/documents/<id>/file, bound to the document, the signed-in staff member and an expiry. */
export function signDocumentLink(documentId: string, staffId: string, now = Date.now()): string {
  const exp = Math.floor((now + DOCUMENT_LINK_TTL_MS) / 1000);
  return `${exp}.${mac(documentId, staffId, exp)}`;
}

export function verifyDocumentLink(token: string | null, documentId: string, staffId: string, now = Date.now()): 'OK' | 'EXPIRED' | 'BAD' {
  const m = /^(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(token ?? '');
  if (!m) return 'BAD';
  const exp = Number(m[1]);
  const want = Buffer.from(mac(documentId, staffId, exp));
  const got = Buffer.from(m[2]!);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return 'BAD';
  return exp * 1000 < now ? 'EXPIRED' : 'OK';
}

/** download: always an attachment; inline: show a PDF in the browser (images are inline by default). */
export const documentFileUrl = (documentId: string, staffId: string, opts: { download?: boolean; inline?: boolean } = {}) =>
  `/api/documents/${documentId}/file?t=${signDocumentLink(documentId, staffId)}${opts.download ? '&download=1' : opts.inline ? '&inline=1' : ''}`;

export interface RouteErrorBody {
  ok: false;
  message: string;
  fieldErrors?: Record<string, string>;
}

/**
 * Known errors -> status + plain-English message (as runAction does for server actions). Anything else is logged
 * with name / code / a reference only (D2: never the message, it may hold personal data).
 */
export async function routeError(e: unknown): Promise<{ status: number; body: RouteErrorBody }> {
  const tc = await routeTranslations('common');
  if (e instanceof ValidationError) return { status: 400, body: { ok: false, message: e.message, fieldErrors: e.fieldErrors } };
  if (e instanceof ForbiddenError) return { status: 403, body: { ok: false, message: e.message } };
  if (e instanceof NotFoundError) return { status: 404, body: { ok: false, message: e.message } };
  if (e instanceof ConflictError) return { status: 409, body: { ok: false, message: e.message } };
  if (e instanceof DomainError) return { status: 422, body: { ok: false, message: e.message } };
  if (isInvalidTextRepresentation(e)) {
    return { status: 400, body: { ok: false, message: tc('invalidInput') } };
  }
  const ref = randomBytes(5).toString('hex').toUpperCase().slice(0, 8);
  const code = (e as { code?: unknown } | null)?.code;
  console.error('[documents] unexpected error', { name: e instanceof Error ? e.name : typeof e, code: typeof code === 'string' ? code : null, ref });
  return { status: 500, body: { ok: false, message: tc('unexpectedErrorRef', { ref }) } };
}

/** Upload request cap: the 10 MB file limit plus room for the multipart envelope and the small text fields. */
export const UPLOAD_BODY_CAP = 10 * 1024 * 1024 + 256 * 1024;

/**
 * Reads a request body but stops (and cancels the stream) as soon as it passes `cap` bytes, whatever the
 * Content-Length said (or when there is none: chunked uploads). Returns null when the body is too large.
 */
export async function readCappedBody(req: Request, cap: number): Promise<Uint8Array | null> {
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.byteLength; }
  return out;
}
